// Máximo de votos contabilizables por usuario (en total, 1 a 50) — motor recomendado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDelimited } from "../../public/js/tiktok-counter/core/parse-csv.js";
import { runCount } from "../../public/js/tiktok-counter/core/engine.js";
import { EngineHost } from "../../public/js/tiktok-counter/core/engine-host.js";
import { RECOMMENDED_RULES, ORIGINAL_RULES, sanitizeRules, presetOf, describeRules } from "../../public/js/tiktok-counter/core/rules.js";

const PARTICIPANTS = "Emily: emi\nIddy: idi\nCassie: cassie\nEva: eva\nHugo: hugo";
const run = (csv, rules = {}) => runCount(parseDelimited(csv), { participantsText: PARTICIPANTS, rules: { ...RECOMMENDED_RULES, ...rules } });
const tally = (out) => Object.fromEntries(out.results.map((r) => [r.name, r.votes]));
const at = (out, line) => out.records.find((r) => r.line === line);
const TOTAL = (max, extra = {}) => ({ limitTotalPerUser: true, maxTotalPerUser: max, ...extra });

test("valor predeterminado: desactivado, 10 votos; el preset recomendado no cambia", () => {
  assert.equal(RECOMMENDED_RULES.limitTotalPerUser, false);
  assert.equal(RECOMMENDED_RULES.maxTotalPerUser, 10);
  assert.equal(presetOf(RECOMMENDED_RULES), "recommended");
  assert.equal(presetOf({ ...RECOMMENDED_RULES, limitTotalPerUser: true }), "custom");
  assert.equal(presetOf({ ...RECOMMENDED_RULES, maxTotalPerUser: 5 }), "custom");
});

test("el máximo se puede configurar solo entre 1 y 50", () => {
  for (const [input, expected] of [[1, 1], [25, 25], [50, 50], [0, 1], [-3, 1], [51, 50], [999, 50], ["7", 7], ["abc", 10], [undefined, 10]]) {
    assert.equal(sanitizeRules({ maxTotalPerUser: input }).maxTotalPerUser, expected, String(input));
  }
});

test("un usuario vota a distintos participantes hasta el máximo total; el resto se excluye", () => {
  const csv = "Username,Comment\nu,Emily 9009\nu,Iddy 9009\nu,Cassie 9009\nu,Eva 9009\nv,Eva 9009";
  const out = run(csv, TOTAL(3));
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 1, Hugo: 0 }, "Eva solo recibe el voto de v");
  const r5 = at(out, 5);
  assert.equal(r5.category, "limit");
  assert.equal(r5.reasonCode, "USER_TOTAL_LIMIT");
  assert.match(r5.reason, /máximo total de 3 votos por usuario/);
  assert.equal(r5.keptLine, 4, "fila donde el usuario alcanzó el tope");
  assert.equal(at(out, 6).status, "valid", "otro usuario no se ve afectado");
});

test("comentario con varios participantes que llega al máximo: parcialmente válido, cuentan los primeros mencionados", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,iddy cassie eva 9009", TOTAL(3));
  const partial = at(out, 3);
  assert.equal(partial.category, "partial");
  assert.deepEqual(partial.acceptedVotes, ["Iddy", "Cassie"]);
  assert.deepEqual(partial.excludedVotes, ["Eva"]);
  assert.match(partial.reason, /máximo total de 3 votos por usuario/);
  assert.equal(out.stats.votes, 3);
  assert.equal(out.stats.excludedVotes, 1);
});

test("funciona junto con el límite por participante", () => {
  const csv = "Comment ID,Username,Comment\n1,u,Emily 9009\n2,u,emily al 9009\n3,u,Iddy 9009\n4,u,emily cassie 9009\n5,u,Eva 9009";
  const out = run(csv, TOTAL(3, { maxPerUser: 1 }));
  assert.deepEqual(tally(out), { Emily: 1, Iddy: 1, Cassie: 1, Eva: 0, Hugo: 0 });
  assert.equal(at(out, 3).reasonCode, "USER_LIMIT", "repite Emily: límite por participante");
  assert.equal(at(out, 5).category, "partial", "Emily excluida por participante, Cassie aceptada");
  assert.equal(at(out, 6).reasonCode, "USER_TOTAL_LIMIT", "Eva: ya llegó a 3 en total");
  const two = run(csv, TOTAL(4, { maxPerUser: 2 }));
  assert.deepEqual(tally(two), { Emily: 2, Iddy: 1, Cassie: 1, Eva: 0, Hugo: 0 });
  assert.deepEqual(at(two, 5).excludedVotes, ["Emily"], "tercer voto a Emily: límite por participante");
  assert.equal(at(two, 6).reasonCode, "USER_TOTAL_LIMIT", "Eva: ya sumó 4 en total");
  const both = run(csv, TOTAL(3, { maxPerUser: 2 }));
  assert.deepEqual(at(both, 5).acceptedVotes, [], "emily excluida por participante y cassie por el total");
  assert.equal(at(both, 5).reasonCode, "USER_LIMIT");
  assert.match(at(both, 5).reason, /límite de 2 votos por participante y el máximo total de 3 votos por usuario/);
});

test("el máximo total también aplica con el límite por participante desactivado", () => {
  const out = run("Comment ID,Username,Comment\n1,u,Emily 9009\n2,u,Emily 9009\n3,u,Emily 9009", TOTAL(2, { limitPerUser: false }));
  assert.equal(tally(out).Emily, 2);
  assert.equal(at(out, 4).reasonCode, "USER_TOTAL_LIMIT");
});

test("máximos 1, 2, 3 y 50", () => {
  let csv = "Comment ID,Username,Comment";
  const names = ["Emily", "Iddy", "Cassie", "Eva", "Hugo"];
  for (let i = 0; i < 60; i++) csv += `\n${i},u,${names[i % 5]} ${i} 9009`;
  for (const [max, expected] of [[1, 1], [2, 2], [3, 3], [50, 50]]) {
    const out = run(csv, TOTAL(max, { limitPerUser: false }));
    assert.equal(out.stats.votes, expected, `máximo ${max}`);
  }
});

test("desactivado no tiene efecto", () => {
  const csv = "Username,Comment\nu,Emily 9009\nu,Iddy 9009\nu,Cassie 9009";
  assert.equal(run(csv, { maxTotalPerUser: 1 }).stats.votes, 3);
});

test("sin usuario identificado y aceptando votos sin usuario: no se aplica el máximo", () => {
  const out = run("Comment\nEmily 9009\nIddy 9009\nCassie 9009", TOTAL(1, { acceptMissingUser: true }));
  assert.equal(out.stats.votes, 3);
});

test("reprocesamiento al cambiar el máximo y descripción en el historial", () => {
  const host = new EngineHost();
  host.loadDelimited({ bytes: new TextEncoder().encode("Username,Comment\nu,Emily 9009\nu,Iddy 9009\nu,Cassie 9009\nu,Eva 9009") });
  const votes = (rules) => host.count({ participantsText: PARTICIPANTS, rules: { ...RECOMMENDED_RULES, ...rules } }).stats.votes;
  assert.equal(votes(TOTAL(1)), 1);
  assert.equal(votes(TOTAL(2)), 2);
  assert.equal(votes(TOTAL(50)), 4);
  assert.equal(votes({ limitTotalPerUser: false }), 4);
  assert.ok(describeRules(TOTAL(5)).includes("Máximo 5 votos contabilizables por usuario en total"));
});

test("Reglas originales no se modifican", () => {
  const csv = "Username,Comment\nu,Emily 9009\nu,Iddy 9009\nu,Cassie 9009";
  const out = runCount(parseDelimited(csv), { participantsText: PARTICIPANTS, rules: { ...ORIGINAL_RULES, limitTotalPerUser: true, maxTotalPerUser: 1 } });
  assert.equal(out.engine, "original");
  assert.equal(out.stats.votes, 3);
});
