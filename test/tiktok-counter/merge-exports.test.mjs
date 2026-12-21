// Unir varias exportaciones del mismo video en un solo conteo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineHost } from "../../public/js/tiktok-counter/core/engine-host.js";
import { RECOMMENDED_RULES } from "../../public/js/tiktok-counter/core/rules.js";

const PARTICIPANTS = "Emily: emi\nIddy: idi\nCassie: cassie\nEva: eva";
const enc = (t) => new TextEncoder().encode(t);
const H = "Comment ID,Reply to,Comment,Nickname,Username,User ID,Comment Date,Digg Count";
const row = (id, user, comment, date, digg = 0) => `${id},,${comment},${user},${user},u${user},"=""${date}""",${digg}`;
const tally = (out) => Object.fromEntries(out.results.map((r) => [r.name, r.votes]));
const count = (host, rules = {}) => host.count({ participantsText: PARTICIPANTS, rules: { ...RECOMMENDED_RULES, ...rules } });

// Tres exportaciones que se solapan: cada una omite comentarios que otra sí tiene.
const A = [H, row(1, "ana", "Emily al 9009", "12/18/2026 19:00:00"), row(2, "beto", "Iddy al 9009", "12/18/2026 19:05:00"), row(3, "caro", "Cassie al 9009", "12/18/2026 19:10:00")].join("\n");
const B = [H, row(2, "beto", "Iddy al 9009", "12/18/2026 19:05:00", 5), row(4, "dani", "Eva al 9009", "12/18/2026 19:20:00"), row(1, "ana", "Emily al 9009", "12/18/2026 19:00:00")].join("\n");
const C = [H, row(5, "ana", "emily otra vez 9009", "12/18/2026 18:50:00"), row(4, "dani", "Eva al 9009", "12/18/2026 19:20:00"), row(4, "dani", "Eva al 9009", "12/18/2026 19:20:00")].join("\n");

function merged(...texts) {
  const host = new EngineHost();
  host.loadDelimited({ bytes: enc(texts[0]), name: "a.csv" });
  let info;
  texts.slice(1).forEach((t, i) => { info = host.appendDelimited({ bytes: enc(t), name: `${"bc"[i]}.csv` }); });
  return { host, info };
}

test("la unión recupera comentarios que faltan en alguna exportación y no cuenta dos veces los repetidos", () => {
  const solo = new EngineHost();
  solo.loadDelimited({ bytes: enc(B), name: "b.csv" });
  assert.deepEqual(tally(count(solo)), { Emily: 1, Iddy: 1, Cassie: 0, Eva: 1 });
  const { host, info } = merged(A, B, C);
  assert.equal(info.kind, "merged");
  assert.deepEqual(info.sources.map((s) => s.name), ["a.csv", "b.csv", "c.csv"]);
  const out = count(host);
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 1 });
  assert.equal(out.stats.byReason.DUP_MERGED, 4, "IDs 2 y 1 de b.csv y las dos copias del ID 4 en c.csv");
  assert.equal(out.stats.byReason.DUP_ROW, undefined);
  const dup = out.records.find((r) => r.reasonCode === "DUP_MERGED" && r.commentId === "2");
  assert.equal(dup.source, 1);
  assert.match(dup.reason, /fila 3 del archivo 1/);
  assert.deepEqual(out.sources.map((s) => [s.name, s.added, s.alreadyIncluded]), [["a.csv", 3, 0], ["b.csv", 1, 2], ["c.csv", 1, 2]]);
});

test("el orden por fecha se aplica sobre todas las exportaciones juntas", () => {
  const { host } = merged(A, B, C);
  const out = count(host);
  // ana: ID 5 (18:50, en c.csv) es anterior al ID 1 (19:00, en a.csv) → cuenta el de c.csv.
  const kept = out.records.find((r) => r.user === "ana" && r.status === "valid");
  assert.equal(kept.commentId, "5");
  assert.equal(kept.source, 2);
  const limited = out.records.find((r) => r.commentId === "1" && r.source === 0);
  assert.equal(limited.reasonCode, "USER_LIMIT");
  assert.match(limited.reason, /fila 2 del archivo 3/);
});

test("la auditoría queda ordenada por archivo y fila", () => {
  const { host } = merged(A, B, C);
  const out = count(host);
  const positions = out.records.map((r) => [r.source, r.line]);
  const sorted = [...positions].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(positions, sorted);
});

test("columnas en otro orden se alinean por nombre; columnas extra se ignoran con aviso", () => {
  const reordered = ["Username,Comment Date,Comment,Comment ID,Nickname,Reply to,User ID,Digg Count,Extra", `zoe,"=""12/18/2026 19:30:00""",Cassie al 9009,9,zoe,,uz,0,x`].join("\n");
  const { host, info } = merged(A, reordered);
  assert.ok(info.importWarnings.some((w) => w.code === "EXTRA_COLUMNS"));
  const out = count(host);
  const zoe = out.records.find((r) => r.user === "zoe");
  assert.equal(zoe.status, "valid");
  assert.equal(zoe.commentId, "9");
  assert.equal(tally(out).Cassie, 2);
});

test("una exportación con columnas distintas se rechaza sin romper el conteo", () => {
  const host = new EngineHost();
  host.loadDelimited({ bytes: enc(A), name: "a.csv" });
  assert.throws(() => host.appendDelimited({ bytes: enc("Usuario,Texto\nana,Emily 9009"), name: "otra.csv" }), { code: "COLUMNS_MISMATCH" });
  assert.deepEqual(tally(count(host)), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 0 }, "el primer archivo sigue intacto");
});

test("sin máximo de exportaciones: se pueden unir 25 y cada comentario cuenta una vez", () => {
  const host = new EngineHost();
  host.loadDelimited({ bytes: enc(A), name: "1.csv" });
  let info;
  for (let i = 2; i <= 25; i++) info = host.appendDelimited({ bytes: enc(i % 2 ? A : B), name: `${i}.csv` });
  assert.equal(info.sources.length, 25);
  assert.deepEqual(tally(count(host)), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 1 });
});

test("el límite total de filas entre todas las exportaciones se mantiene", () => {
  const host = new EngineHost();
  host.loadDelimited({ bytes: enc(A), name: "1.csv" });
  const header = { cells: H.split(","), line: 1, empty: false };
  const rows = Array.from({ length: 500000 }, (_, i) => ({ cells: [String(i), "", "hola", "u", "u", "uu", "", "0"], line: i + 2, empty: false }));
  const huge = { records: [header, ...rows], name: "enorme.csv", kind: "delimited" };
  assert.throws(() => host.appendTable(huge), { code: "TOO_MANY_ROWS" });
});

test("sin unir, un solo archivo funciona igual que antes", () => {
  const host = new EngineHost();
  const info = host.loadDelimited({ bytes: enc(A), name: "a.csv" });
  assert.equal(info.kind, "delimited");
  const out = count(host);
  assert.equal(out.sources, null);
  assert.ok(out.records.every((r) => r.source === 0));
  assert.doesNotMatch(out.records.map((r) => r.reason).join(" "), /archivo/);
});
