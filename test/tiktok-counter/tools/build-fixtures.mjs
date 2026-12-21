// Regenera los CSV de ejemplo y sus resultados "dorados" usando el contador ORIGINAL.
// Uso: node test/tiktok-counter/tools/build-fixtures.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { makeCsv, HEADER_SETS, DEFAULT_PARTICIPANTS } from "../helpers/corpus.mjs";
import { original } from "../helpers/original.mjs";

const dir = fileURLToPath(new URL("../fixtures/csv/", import.meta.url));
mkdirSync(dir, { recursive: true });
const specs = [
  { file: "tiktok-export-comma.csv", seed: 11, opts: { rows: 120, delimiter: ",", headers: HEADER_SETS[0] } },
  { file: "excel-es-semicolon-bom.csv", seed: 22, opts: { rows: 90, delimiter: ";", headers: HEADER_SETS[1], bom: true, eol: "\r\n" } },
  { file: "unique-id-tabs.tsv", seed: 33, opts: { rows: 80, delimiter: "\t", headers: HEADER_SETS[2] } },
  { file: "author-content.csv", seed: 44, opts: { rows: 70, delimiter: ",", headers: HEADER_SETS[3] } },
  { file: "only-comment.csv", seed: 55, opts: { rows: 40, delimiter: ",", headers: HEADER_SETS[4] } },
];
const golden = {};
for (const { file, seed, opts } of specs) {
  const text = makeCsv(seed, opts);
  writeFileSync(dir + file, text, "utf8");
  for (const strict of [false, true]) {
    const { rows, headers } = original.parseCsv(text);
    golden[`${file}|strict=${strict}`] = original.count(rows, headers, DEFAULT_PARTICIPANTS, strict);
  }
}
writeFileSync(dir + "golden-original.json", JSON.stringify(golden, null, 1));
console.log("Fixtures regenerados:", specs.map((s) => s.file).join(", "));
