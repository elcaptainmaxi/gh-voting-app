// Límite de votos por combinación (usuario, participante) — motor recomendado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDelimited } from "../../public/js/tiktok-counter/core/parse-csv.js";
import { runCount } from "../../public/js/tiktok-counter/core/engine.js";
import { EngineHost } from "../../public/js/tiktok-counter/core/engine-host.js";
import { RECOMMENDED_RULES, ORIGINAL_RULES } from "../../public/js/tiktok-counter/core/rules.js";
import { toCsv, VALID_EXPORT_FIELDS, AUDIT_EXPORT_FIELDS } from "../../public/js/tiktok-counter/core/exports.js";

const PARTICIPANTS = "Emily: emi\nIddy: idi\nCassie\nEva\nHugo";
const run = (csv, rules = {}) => runCount(parseDelimited(csv), { participantsText: PARTICIPANTS, rules: { ...RECOMMENDED_RULES, ...rules } });
const tally = (out) => Object.fromEntries(out.results.map((r) => [r.name, r.votes]));
const at = (out, line) => out.records.find((r) => r.line === line);

// Archivo con la forma del ejemplo real: las filas de interés quedan en las líneas 198, 261 y 502.
function esmeraldaCsv() {
  const lines = ["Comment ID,Username,Comment"];
  for (let line = 2; line <= 502; line++) {
    if (line === 198) lines.push("c198,esmeralda.amaroo,emily al 9009 iddy al 9009");
    else if (line === 261) lines.push("c261,esmeralda.amaroo,emily al 9009 iddy al 9009");
    else if (line === 502) lines.push("c502,esmeralda.amaroo,cassie al 9009 eva al 9009");
    else lines.push(`c${line},relleno${line},hola`);
  }
  return lines.join("\n");
}

test("ejemplo real: esmeralda.amaroo (filas 198, 261 y 502)", () => {
  const out = run(esmeraldaCsv());
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 1, Hugo: 0 });
  const r198 = at(out, 198);
  assert.equal(r198.category, "valid");
  assert.deepEqual(r198.acceptedVotes, ["Emily", "Iddy"]);
  const r261 = at(out, 261);
  assert.equal(r261.category, "duplicate", "comentario repetido: no se cuenta de nuevo");
  assert.equal(r261.reasonCode, "DUP_USER_TEXT");
  assert.deepEqual(r261.acceptedVotes, []);
  assert.deepEqual(r261.excludedVotes, ["Emily", "Iddy"]);
  assert.equal(r261.keptLine, 198);
  const r502 = at(out, 502);
  assert.equal(r502.category, "valid", "la fila 502 NO se rechaza: Cassie y Eva son votos nuevos");
  assert.deepEqual(r502.acceptedVotes, ["Cassie", "Eva"]);
  assert.equal(out.stats.votes, 4);
});

test("un usuario votando a distintos participantes en comentarios distintos", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,Iddy 9009\nu,Cassie 9009\nu,Eva 9009");
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 1, Hugo: 0 });
  assert.equal(out.stats.limited, 0);
});

test("un usuario repitiendo el voto al mismo participante (texto distinto) excede el límite", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,emily al 9009!!\nu,EMI 9 0 0 9");
  assert.equal(tally(out).Emily, 1);
  assert.equal(at(out, 3).category, "limit");
  assert.equal(at(out, 3).reasonCode, "USER_LIMIT");
  assert.match(at(out, 3).reason, /Emily \(ya votado en la fila 2\)/);
  assert.equal(at(out, 4).category, "limit");
});

test("un comentario con varios participantes suma a todos", () => {
  const out = run("Username,Comment\nu,emily iddy cassie 9009");
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 0, Hugo: 0 });
  assert.deepEqual(at(out, 2).acceptedVotes, ["Emily", "Iddy", "Cassie"]);
});

test("comentario parcialmente válido: solo cuentan los participantes nuevos", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,emily y eva 9009");
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 0, Cassie: 0, Eva: 1, Hugo: 0 });
  const partial = at(out, 3);
  assert.equal(partial.category, "partial");
  assert.equal(partial.status, "valid");
  assert.equal(partial.categoryLabel, "Parcialmente válido");
  assert.deepEqual(partial.acceptedVotes, ["Eva"]);
  assert.deepEqual(partial.excludedVotes, ["Emily"]);
  assert.equal(partial.keptLine, 2);
  assert.equal(out.stats.partial, 1);
  assert.equal(out.stats.validComments, 2);
  assert.equal(out.stats.votes, 2);
  assert.equal(out.stats.excludedVotes, 1);
});

test("límites configurables: 1, 2 y 3 votos por participante y usuario", () => {
  const csv = "Username,Comment\nu,Emily 9009\nu,emily al 9009\nu,emi 9009\nu,EMILY!! 9009\nu,Iddy 9009\nv,Emily 9009";
  const expected = { 1: 2, 2: 3, 3: 4 };
  for (const max of [1, 2, 3]) {
    const out = run(csv, { maxPerUser: max });
    assert.equal(tally(out).Emily, expected[max], `máximo ${max}`);
    assert.equal(tally(out).Iddy, 1, `máximo ${max}`);
    assert.equal(out.records.filter((r) => r.category === "limit").length, 4 - max, `máximo ${max}`);
  }
  // Con límite 2, el mismo texto repetido SÍ suma la segunda vez (no es duplicado mientras aporte un voto).
  const same = run("Comment ID,Username,Comment\n1,u,emily al 9009\n2,u,emily al 9009\n3,u,emily al 9009", { maxPerUser: 2 });
  assert.equal(tally(same).Emily, 2);
  assert.equal(at(same, 4).reasonCode, "DUP_USER_TEXT");
});

test("límite en comentario con varios participantes y límite 2", () => {
  const out = run("Comment ID,Username,Comment\n1,u,emily iddy 9009\n2,u,emily 9009\n3,u,emily iddy 9009", { maxPerUser: 2 });
  assert.deepEqual(tally(out), { Emily: 2, Iddy: 2, Cassie: 0, Eva: 0, Hugo: 0 });
  assert.equal(at(out, 4).category, "partial");
  assert.deepEqual(at(out, 4).acceptedVotes, ["Iddy"]);
  assert.deepEqual(at(out, 4).excludedVotes, ["Emily"]);
});

test("duplicados exactos y Comment ID repetidos se siguen detectando antes del límite", () => {
  const out = run("Comment ID,Username,Comment\n1,u,Emily 9009\n1,u,Emily 9009\n1,v,Eva 9009\n2,w,Cassie 9009");
  assert.equal(at(out, 3).reasonCode, "DUP_ROW");
  assert.equal(at(out, 4).reasonCode, "DUP_ID");
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 0, Cassie: 1, Eva: 0, Hugo: 0 });
});

test("límite desactivado: cada comentario suma todos sus participantes", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,emily al 9009", { limitPerUser: false });
  assert.equal(tally(out).Emily, 2);
});

test("reprocesamiento: cambiar la configuración recalcula con el mismo archivo en memoria", () => {
  const host = new EngineHost();
  const csv = "Username,Comment\nu,Emily 9009\nu,emily y eva 9009\nu,emily al 9009";
  host.loadDelimited({ bytes: new TextEncoder().encode(csv) });
  const base = { participantsText: PARTICIPANTS };
  const one = host.count({ ...base, rules: { ...RECOMMENDED_RULES, maxPerUser: 1 } });
  const two = host.count({ ...base, rules: { ...RECOMMENDED_RULES, maxPerUser: 2 } });
  const off = host.count({ ...base, rules: { ...RECOMMENDED_RULES, limitPerUser: false } });
  const original = host.count({ ...base, rules: ORIGINAL_RULES });
  assert.deepEqual([tally(one).Emily, tally(one).Eva], [1, 1]);
  assert.deepEqual([tally(two).Emily, tally(two).Eva], [2, 1]);
  assert.deepEqual([tally(off).Emily, tally(off).Eva], [3, 1]);
  assert.equal(original.engine, "original", "Reglas originales siguen disponibles sobre el mismo archivo");
  assert.match(one.engineVersion, /^recommended-/);
});

test("porcentajes y exportaciones usan solo los votos aceptados", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,emily y eva 9009");
  const total = out.results.reduce((s, r) => s + r.votes, 0);
  assert.equal(total, 2);
  assert.deepEqual(out.results.filter((r) => r.votes).map((r) => [r.name, r.pct]), [["Emily", 50], ["Eva", 50]]);
  const validCsv = toCsv(out.records.filter((r) => r.status === "valid"), VALID_EXPORT_FIELDS);
  assert.match(validCsv, /"Votos contados"/);
  assert.match(validCsv, /"Eva","3","Emily","Parcialmente válido"/);
  const auditCsv = toCsv(out.records, AUDIT_EXPORT_FIELDS);
  assert.match(auditCsv, /"Votos aceptados","Votos excluidos"/);
});

test("Reglas originales no cambian (1 voto por participante y usuario, conserva el más reciente)", () => {
  const csv = "Username,Comment\nu,Emily 9009\nu,emily y eva 9009\nu,Cassie 9009";
  const out = runCount(parseDelimited(csv), { participantsText: "Emily: emi\nIddy: idi\nCassie: cassie\nEva: eva\nHugo: hugo", rules: ORIGINAL_RULES });
  assert.equal(out.engine, "original");
  // Comportamiento original: hay un comentario con 2 participantes → se conserva solo ese.
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 0, Cassie: 0, Eva: 1, Hugo: 0 });
});
