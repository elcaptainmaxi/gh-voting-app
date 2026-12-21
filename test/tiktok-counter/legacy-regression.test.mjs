// Etapa 0 — Regresión: el preset "Reglas originales" debe dar EXACTAMENTE
// los mismos resultados que el contador original.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { original } from "./helpers/original.mjs";
import { makeCsv, HEADER_SETS, DEFAULT_PARTICIPANTS } from "./helpers/corpus.mjs";
import { rng } from "./helpers/random.mjs";
import { legacyParseCsv, legacyCount, legacyDetect, legacyParseAliases } from "../../public/js/tiktok-counter/core/legacy.js";
import { runCount } from "../../public/js/tiktok-counter/core/engine.js";
import { parseDelimited } from "../../public/js/tiktok-counter/core/parse-csv.js";
import { ORIGINAL_RULES } from "../../public/js/tiktok-counter/core/rules.js";

const fixtures = fileURLToPath(new URL("./fixtures/csv/", import.meta.url));
const golden = JSON.parse(readFileSync(fixtures + "golden-original.json", "utf8"));

function runOriginal(text, config, strict) {
  const { rows, headers } = original.parseCsv(text);
  return original.count(rows, headers, config, strict);
}
function runLegacy(text, config, strict) {
  const { rows, headers } = legacyParseCsv(text);
  return legacyCount(rows, headers, config, strict);
}
const plain = (value) => JSON.parse(JSON.stringify(value));

test("los CSV de ejemplo producen los resultados dorados del contador original", () => {
  for (const [key, expected] of Object.entries(golden)) {
    const [file, strictFlag] = key.split("|");
    const text = readFileSync(fixtures + file, "utf8");
    const strict = strictFlag === "strict=true";
    assert.deepEqual(plain(runLegacy(text, DEFAULT_PARTICIPANTS, strict)), expected, `legacy.js difiere en ${key}`);
    assert.deepEqual(plain(runOriginal(text, DEFAULT_PARTICIPANTS, strict)), expected, `el original difiere de su propio resultado dorado en ${key}`);
  }
});

test("fuzz: 400 CSV aleatorios dan resultados idénticos al original", () => {
  const configs = [
    DEFAULT_PARTICIPANTS,
    "Ana: ana, anita\nLucía: lu, lucia\nLu: lu",
    "Hugo:hugo\nsin dos puntos\n: vacío\nRoma: roma, r0ma, ro ma",
  ];
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed * 7919);
    const text = makeCsv(seed, {
      rows: r.int(2, 70),
      delimiter: r.pick([",", ";", "\t"]),
      headers: r.pick(HEADER_SETS),
      bom: r.chance(0.3),
      eol: r.pick(["\n", "\r\n"]),
    });
    const config = r.pick(configs);
    const strict = r.chance(0.5);
    let expected;
    let expectedError = null;
    try { expected = runOriginal(text, config, strict); } catch (error) { expectedError = error.message; }
    if (expectedError) {
      assert.throws(() => runLegacy(text, config, strict), { message: expectedError }, `seed ${seed}`);
    } else {
      assert.deepEqual(plain(runLegacy(text, config, strict)), plain(expected), `seed ${seed}`);
    }
  }
});

test("detect y parseAliases coinciden con el original en casos borde", () => {
  const cases = ["Hugo 9009", "hugo 990099", "19009", "no voten a hugo, roma 9009", "r0ma 9 0 0 9", "Tomasito al 9009", "", "9009", "ROMA9009HUGO", "x".repeat(500) + " xeli 9009"];
  const config = DEFAULT_PARTICIPANTS;
  for (const strict of [false, true]) {
    for (const value of cases) {
      assert.deepEqual(legacyDetect(value, legacyParseAliases(config).aliases, strict), original.detect(value, original.parseAliases(config).aliases, strict), value);
    }
  }
});

test("el motor nuevo con el preset original reproduce al original (CSV de ejemplo)", () => {
  for (const [key, expected] of Object.entries(golden)) {
    const [file, strictFlag] = key.split("|");
    const text = readFileSync(fixtures + file, "utf8");
    const table = parseDelimited(text);
    const outcome = runCount(table, { participantsText: DEFAULT_PARTICIPANTS, rules: { ...ORIGINAL_RULES, namesBeforeCodeOnly: strictFlag === "strict=true" } });
    assert.deepEqual(outcome.results.map(({ name, votes }) => ({ name, votes })), expected.results, `resultados ${key}`);
    assert.equal(outcome.stats.validComments, expected.valid.length, `válidos ${key}`);
    assert.equal(outcome.stats.rejected, expected.invalid.length, `rechazados ${key}`);
    assert.equal(outcome.stats.duplicates, expected.duplicates, `duplicados ${key}`);
    assert.deepEqual(outcome.legacy.raw.valid.map((x) => x.line), expected.valid.map((x) => x.line), `filas válidas ${key}`);
  }
});
