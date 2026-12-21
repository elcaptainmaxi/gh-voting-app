// Etapas 1 y 3 — Motor recomendado: lectura, columnas, validación y resultados.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readDelimitedFile, parseDelimited, decodeText } from "../../public/js/tiktok-counter/core/parse-csv.js";
import { runCount, describeTable } from "../../public/js/tiktok-counter/core/engine.js";
import { RECOMMENDED_RULES, sanitizeRules, presetOf } from "../../public/js/tiktok-counter/core/rules.js";
import { computeResults, pctSumTenths } from "../../public/js/tiktok-counter/core/tally.js";
import { parseParticipants } from "../../public/js/tiktok-counter/core/aliases.js";
import { toCsv, neutralizeCell } from "../../public/js/tiktok-counter/core/exports.js";
import { DEFAULT_PARTICIPANTS } from "./helpers/corpus.mjs";

const enc = (text) => new TextEncoder().encode(text);
function count(csv, rules = {}, extra = {}) {
  const table = typeof csv === "string" ? parseDelimited(csv) : csv;
  return runCount(table, { participantsText: extra.participants ?? DEFAULT_PARTICIPANTS, rules: { ...RECOMMENDED_RULES, ...rules }, mapping: extra.mapping ?? null, headerRow: extra.headerRow ?? null });
}
const tally = (outcome) => Object.fromEntries(outcome.results.map((r) => [r.name, r.votes]));
const byLine = (outcome, line) => outcome.records.find((r) => r.line === line);

test("palabras completas: sin coincidencias parciales ni números pegados al código", () => {
  const out = count('Username,Comment\na,aroma 9009\nb,Tomasito al 9009\nc,romántico 9009\nd,hugo 990099\ne,19009 xeli\nf,Roma 9009\ng,"no voten a hugo, roma 9009"');
  assert.deepEqual(tally(out), { Hugo: 1, Tomás: 0, Roma: 2, Xeli: 0 });
  assert.equal(byLine(out, 2).reasonCode, "NO_PARTICIPANT");
  assert.equal(byLine(out, 3).reasonCode, "NO_PARTICIPANT");
  assert.equal(byLine(out, 5).reasonCode, "NO_CODE");
  assert.equal(byLine(out, 6).reasonCode, "NO_CODE");
  assert.deepEqual(byLine(out, 8).votes, ["Hugo", "Roma"], "un comentario con varios participantes cuenta para todos");
});

test("normalización: mayúsculas, tildes, 0→o, Unicode decorativo, espacios en el código", () => {
  const out = count("Username,Comment\na,HUGO 9 0 0 9\nb,tomás9009\nc,r0ma al ９００９\nd,𝐗𝐞𝐥𝐢 9009\ne,Tomás​ 9009");
  assert.deepEqual(tally(out), { Hugo: 1, Tomás: 2, Roma: 1, Xeli: 1 });
});

test("toggles de normalización realmente cambian la comparación", () => {
  const csv = "Username,Comment\na,HUGO 9009\nb,Tomas 9009";
  assert.deepEqual(tally(count(csv, { ignoreCase: false }, { participants: "Hugo: hugo\nTomás: Tomás" })), { Hugo: 0, Tomás: 1 });
  assert.deepEqual(tally(count(csv, { ignoreCase: false, ignoreAccents: true }, { participants: "Hugo: HUGO\nTomás: Tomas" })), { Hugo: 1, Tomás: 1 });
  assert.deepEqual(tally(count(csv, { ignoreAccents: false }, { participants: "Hugo\nTomás" })), { Hugo: 1, Tomás: 0 });
});

test("código de voto configurable", () => {
  const out = count("Username,Comment\na,Hugo 1234\nb,Roma 9009\nc,Xeli 51234", { voteCode: "1234" });
  assert.deepEqual(tally(out), { Hugo: 1, Tomás: 0, Roma: 0, Xeli: 0 });
  assert.equal(sanitizeRules({ voteCode: "abc" }).voteCode, "9009");
});

test("solo nombres antes del código", () => {
  const out = count("Username,Comment\na,roma 9009 hugo\nb,9009 xeli", { namesBeforeCodeOnly: true });
  assert.deepEqual(tally(out), { Hugo: 0, Tomás: 0, Roma: 1, Xeli: 0 });
});

test("límite por usuario y participante: el mismo usuario puede votar a distintos participantes", () => {
  const out = count("Username,Comment\nAna,Hugo 9009\n@ana ,Roma 9009\nana,Xeli 9009\nANA,hugo al 9009\nbeto,sin voto\nbeto,Roma 9009");
  assert.deepEqual(tally(out), { Hugo: 1, Tomás: 0, Roma: 2, Xeli: 1 });
  assert.equal(byLine(out, 5).reasonCode, "USER_LIMIT", "el usuario normalizado repite a Hugo");
  assert.equal(byLine(out, 5).keptLine, 2);
  assert.equal(byLine(out, 7).status, "valid", "un comentario inválido previo no consume el cupo");
  const off = count("Username,Comment\nana,Hugo 9009\nana,hugo al 9009", { limitPerUser: false });
  assert.equal(tally(off).Hugo, 2);
});

test("identidad de usuario: nombre visible no garantiza el límite; sin usuario se rechaza o se acepta según la opción", () => {
  const display = count("Nickname,Comment\nAna,Hugo 9009\nAna,hugo al 9009\nAna,Roma 9009");
  assert.equal(display.userKind, "display");
  assert.ok(display.warnings.some((w) => w.code === "USER_DISPLAY_ONLY"));
  assert.deepEqual(tally(display), { Hugo: 1, Tomás: 0, Roma: 1, Xeli: 0 });

  const none = count("Comment\nHugo 9009\nRoma 9009");
  assert.equal(none.userKind, "none");
  assert.equal(none.stats.validComments, 0);
  assert.ok(none.warnings.some((w) => w.code === "ALL_MISSING_USER"));
  const accepted = count("Comment\nHugo 9009\nhugo al 9009", { acceptMissingUser: true });
  assert.equal(tally(accepted).Hugo, 2);

  const emptyCell = count("Username,Comment\n,Hugo 9009\nana,Roma 9009");
  assert.equal(byLine(emptyCell, 2).reasonCode, "MISSING_USER");
});

test("duplicados: fila idéntica, mismo ID con distinto contenido, y desactivación", () => {
  const csv = "Comment ID,Username,Comment\n1,ana,Hugo 9009\n1,ana,Hugo 9009\n1,beto,Roma 9009\n2,carla,Xeli 9009";
  const out = count(csv);
  assert.equal(byLine(out, 3).reasonCode, "DUP_ROW");
  assert.equal(byLine(out, 4).reasonCode, "DUP_ID");
  assert.equal(out.stats.duplicates, 2);
  const off = count(csv, { detectDuplicates: false, limitPerUser: false });
  assert.deepEqual(tally(off), { Hugo: 2, Tomás: 0, Roma: 1, Xeli: 1 });
});

test("columnas: 'Video ID' no es ID de comentario y 'Comments' gana a 'Comment ID'", () => {
  const video = count("Video ID,Username,Comment\n777,a,Hugo 9009\n777,b,Roma 9009\n777,c,Xeli 9009");
  assert.equal(video.mapping.commentId, null);
  assert.equal(video.stats.validComments, 3);
  const comments = count("Comment ID,Comments,Username\n1,Hugo 9009,a\n2,Roma 9009,b");
  assert.equal(comments.mapping.comment, 1);
  assert.equal(comments.mapping.commentId, 0);
  assert.equal(comments.stats.validComments, 2);
});

test("columnas: encabezados en español, columnas extra y selección manual", () => {
  const csv = "Likes;Fecha;Usuario;Nombre visible;Comentario;Respuestas\n5;hoy;ana;Ana;Hugo 9009;0\n3;hoy;beto;Beto;Roma 9009;1";
  const out = count(csv);
  assert.deepEqual(out.mapping, { comment: 4, user: 2, displayName: 3, commentId: null, date: 1 });
  const manual = count(csv, {}, { mapping: { comment: 4, user: 3, displayName: null, commentId: null, date: null } });
  assert.equal(manual.userKind, "unique");
  assert.equal(manual.stats.validComments, 2);
});

test("sin columna de comentarios reconocible: se pide confirmación", () => {
  assert.throws(() => count("A,B\n1,2\n3,4"), { code: "MAPPING_REQUIRED" });
  const byContent = describeTable(parseDelimited("Columna1,Columna2\nana,Hugo 9009\nbeto,Roma 9009"));
  assert.equal(byContent.detection.mapping.comment, 1);
  assert.ok(byContent.detection.ambiguous.includes("comment"));
});

test("fila de encabezados detectada aunque haya filas de título", () => {
  const csv = "Exportación de comentarios,,\nVideo: gala 3,,\n,,\nUsername,Nickname,Comment\nana,Ana,Hugo 9009";
  const info = describeTable(parseDelimited(csv));
  assert.equal(info.headerRow, 3);
  const out = count(csv);
  assert.equal(out.stats.validComments, 1);
  assert.equal(out.records[0].line, 5);
});

test("filas vacías, registros incompletos y errores de Excel quedan en la auditoría con su motivo", () => {
  const csv = 'Username,Comment\nana,Hugo 9009\n\nbeto,\ncarla,#N/A\ndani,"línea\npartida 9009 roma"\neze,Xeli 9009';
  const out = count(csv);
  assert.equal(byLine(out, 3).reasonCode, "EMPTY_ROW");
  assert.equal(byLine(out, 4).reasonCode, "MISSING_COMMENT");
  assert.equal(byLine(out, 5).reasonCode, "UNPARSEABLE");
  assert.equal(byLine(out, 6).status, "valid");
  assert.equal(byLine(out, 8).status, "valid", "la línea del archivo cuenta los saltos dentro de comillas");
  assert.equal(out.stats.processed, 6);
  assert.equal(out.stats.rejected, 3);
  assert.equal(out.records.filter((r) => r.status === "rejected").every((r) => r.reason), true);
});

test("los datos originales no se modifican durante la normalización", () => {
  const out = count("Username,Comment\n @Ána ,  HÚGO   al 9 0 0 9  ");
  assert.equal(out.records[0].comment, "  HÚGO   al 9 0 0 9  ");
  assert.equal(out.records[0].user, " @Ána ");
  assert.equal(out.records[0].userKey, "ána");
});

test("porcentajes: resto mayor, empatados con igual porcentaje y ranking con empates", () => {
  const results = computeResults(["A", "B", "C"], new Map([["A", 1], ["B", 1], ["C", 1]]));
  assert.deepEqual(results.map((r) => r.pct), [33.3, 33.3, 33.3], "empatados: mismo porcentaje");
  assert.equal(pctSumTenths(results), 999);
  const seven = computeResults(["Hugo", "Tomás", "Roma"], new Map([["Hugo", 3], ["Tomás", 1], ["Roma", 3]]));
  assert.deepEqual(seven.map((r) => [r.name, r.pct]), [["Hugo", 42.8], ["Roma", 42.8], ["Tomás", 14.3]]);
  assert.equal(pctSumTenths(seven), 999, "la décima restante no se puede dar a un solo empatado");
  const noTies = computeResults(["A", "B", "C"], new Map([["A", 7], ["B", 2], ["C", 1]]));
  assert.equal(pctSumTenths(noTies), 1000);
  assert.deepEqual(results.map((r) => [r.name, r.rank]), [["A", 1], ["B", 1], ["C", 1]]);
  const mixed = computeResults(["A", "B", "C", "D"], new Map([["A", 2], ["B", 5], ["C", 5], ["D", 0]]));
  assert.deepEqual(mixed.map((r) => [r.name, r.rank, r.pct]), [["B", 1, 41.7], ["C", 1, 41.7], ["A", 3, 16.6], ["D", 4, 0]]);
  assert.equal(Math.round(mixed.reduce((s, r) => s + r.pct, 0) * 10), 1000);
  const empty = computeResults(["A"], new Map());
  assert.equal(empty[0].pct, 0);
});

test("participantes: línea sin ':', variante repetida y lista vacía", () => {
  const parsed = parseParticipants("Hugo\nAna: lu\nLucía: lu, lucia\n# comentario", RECOMMENDED_RULES);
  assert.deepEqual(parsed.participants.map((p) => p.name), ["Hugo", "Ana", "Lucía"]);
  assert.equal(parsed.warnings.length, 2);
  assert.throws(() => parseParticipants("\n# nada", RECOMMENDED_RULES), { code: "NO_PARTICIPANTS" });
});

test("codificaciones: UTF-8, UTF-8 con BOM, Windows-1252 y UTF-16", () => {
  const utf8 = readDelimitedFile(enc("Username,Comment\nq,Tomás 9009"));
  assert.equal(utf8.encoding, "UTF-8");
  const bom = readDelimitedFile(new Uint8Array([0xef, 0xbb, 0xbf, ...enc("Username,Comment\nq,Tomás 9009")]));
  assert.equal(bom.encoding, "UTF-8 con BOM");
  assert.equal(bom.records[0].cells[0], "Username");
  const ansi = readDelimitedFile(new Uint8Array(Buffer.from("Username;Comment\nq;Tom\xe1s 9009\n", "latin1")));
  assert.equal(ansi.encoding, "Windows-1252");
  assert.equal(ansi.records[1].cells[1], "Tomás 9009");
  assert.ok(ansi.warnings.some((w) => w.code === "ENCODING_FALLBACK"));
  assert.equal(tally(count({ ...ansi, kind: "delimited" })).Tomás, 1);
  const utf16 = readDelimitedFile(new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Username\tComment\r\nq\tXeli 9009", "utf16le")])));
  assert.equal(utf16.delimiter, "\t");
  assert.equal(utf16.records[1].cells[1], "Xeli 9009");
  assert.equal(decodeText(enc("")).text, "");
});

test("archivos vacíos, dañados o binarios dan errores controlados", () => {
  assert.throws(() => readDelimitedFile(new Uint8Array()), { code: "EMPTY_FILE" });
  assert.throws(() => readDelimitedFile(enc("\n\n\r\n")), { code: "EMPTY_FILE" });
  assert.throws(() => readDelimitedFile(enc('Username,Comment\na,"sin cerrar')), { code: "UNCLOSED_QUOTE" });
  assert.throws(() => readDelimitedFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0xff, 0x00])), { code: "BINARY_FILE" });
  assert.throws(() => readDelimitedFile(new Uint8Array(30 * 1024 * 1024 + 1)), { code: "FILE_TOO_LARGE" });
  assert.throws(() => count("Username,Comment\na,Hugo 9009", {}, { participants: "  " }), { code: "NO_PARTICIPANTS" });
});

test("exportación CSV neutraliza fórmulas y conserva el contenido", () => {
  assert.equal(neutralizeCell("=HYPERLINK(\"x\")"), "'=HYPERLINK(\"x\")");
  assert.equal(neutralizeCell("@SUM(1)"), "'@SUM(1)");
  assert.equal(neutralizeCell("Hugo 9009"), "Hugo 9009");
  const csv = toCsv([{ a: '=1+1', b: 'dice "hola"' }], [["a", "A"], ["b", "B"]]);
  assert.equal(csv, '﻿"A","B"\r\n"\'=1+1","dice ""hola"""');
});

test("presets: recomendado, original y personalizado", () => {
  assert.equal(presetOf(RECOMMENDED_RULES), "recommended");
  assert.equal(presetOf({ ...RECOMMENDED_RULES, engine: "original" }), "original");
  assert.equal(presetOf({ ...RECOMMENDED_RULES, maxPerUser: 3 }), "custom");
  assert.equal(sanitizeRules({ maxPerUser: 0 }).maxPerUser, 1);
  assert.equal(sanitizeRules({ maxPerUser: 99999 }).maxPerUser, 1000);
});

test("comparación con reglas originales en el mismo archivo", () => {
  const out = runCount(parseDelimited("Username,Comment\nana,Hugo 9009\nana,Roma 9009\nbeto,aroma 9009"), { participantsText: DEFAULT_PARTICIPANTS, rules: RECOMMENDED_RULES, compareOriginal: true });
  assert.deepEqual(tally(out), { Hugo: 1, Tomás: 0, Roma: 1, Xeli: 0 });
  const original = Object.fromEntries(out.originalComparison.results.map((r) => [r.name, r.votes]));
  assert.deepEqual(original, { Hugo: 1, Tomás: 0, Roma: 2, Xeli: 0 });
});

test("rendimiento: 100.000 comentarios y 20 participantes en tiempo razonable", () => {
  const names = Array.from({ length: 20 }, (_, i) => `Part${String.fromCharCode(97 + i)}x`);
  const participants = names.map((n) => `${n}: ${n.toLowerCase()}, ${n.toLowerCase()}a, ${n.toLowerCase()}o`).join("\n");
  let csv = "Comment ID,Username,Comment\n";
  for (let i = 0; i < 100000; i++) csv += `${i},u${i % 40000},${names[i % 20]} al 9009 vamos\n`;
  const t0 = performance.now();
  const table = readDelimitedFile(enc(csv));
  const t1 = performance.now();
  const out = runCount(table, { participantsText: participants, rules: RECOMMENDED_RULES });
  const t2 = performance.now();
  assert.equal(out.stats.processed, 100000);
  assert.equal(out.stats.validComments, 40000);
  console.log(`  lectura ${(t1 - t0).toFixed(0)} ms · conteo ${(t2 - t1).toFixed(0)} ms`);
  assert.ok(t2 - t1 < 3000, `el conteo tardó ${(t2 - t1).toFixed(0)} ms`);
});
