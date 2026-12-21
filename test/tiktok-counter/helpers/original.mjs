// Carga las funciones puras del contador ORIGINAL (copia textual guardada en fixtures)
// sin ejecutar la parte que toca el DOM. Se usa solo en pruebas de regresión.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../fixtures/original-conteo-tiktok.js", import.meta.url));
const source = readFileSync(file, "utf8");
const pure = source.slice(0, source.indexOf("function table("));
if (!pure.includes("function count(")) throw new Error("No se pudo aislar la lógica del contador original.");

// eslint-disable-next-line no-new-func
export const original = new Function(`${pure}; return { parseAliases, detect, parseCsv, col, count };`)();
