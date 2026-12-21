#!/usr/bin/env node
// Instala la librería OFICIAL SheetJS Community Edition para leer Excel en el contador.
// Uso: npm run contador:sheetjs
//
// Fuente: https://cdn.sheetjs.com (la fuente autorizada de SheetJS; el paquete "xlsx"
// del registro npm está desactualizado en 0.18.5 y tiene vulnerabilidades conocidas).
//
// Verificaciones antes de guardar:
//  1. Descarga por HTTPS solo desde cdn.sheetjs.com, sin seguir redirecciones.
//  2. El paquete oficial (.tgz) declara name "xlsx" y la versión esperada.
//  3. El script independiente (xlsx.full.min.js) es idéntico byte a byte al que viene
//     dentro del paquete oficial (dos descargas independientes del mismo origen).
//  4. El script declara la versión esperada.
//  5. Si existe public/vendor/sheetjs/SHA256SUMS, el hash debe coincidir.
// No ejecuta el código descargado.
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SHEETJS_VERSION = "0.20.3";
const BASE = `https://cdn.sheetjs.com/xlsx-${SHEETJS_VERSION}`;
const TARBALL_URL = `${BASE}/xlsx-${SHEETJS_VERSION}.tgz`;
const SCRIPT_URL = `${BASE}/package/dist/xlsx.full.min.js`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR = path.join(ROOT, "public", "vendor", "sheetjs");

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

async function download(url) {
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw new Error(`No se pudo descargar ${url} (HTTP ${response.status}).`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 40 * 1024 * 1024) throw new Error(`Respuesta demasiado grande desde ${url}.`);
  return buffer;
}

/** Extrae archivos de un .tar (formato ustar/GNU/pax básico). */
export function untar(buffer, wanted) {
  const out = new Map();
  let offset = 0;
  let longName = null;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = field(345, 155);
    let name = longName || (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = null;
    const dataStart = offset + 512;
    const data = buffer.subarray(dataStart, dataStart + size);
    if (type === "L") longName = data.toString("utf8").replace(/\0.*$/s, "");
    else if ((type === "0" || type === "\0") && wanted.includes(name)) out.set(name, Buffer.from(data));
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return out;
}

export function verifyPackage({ tarball, script }) {
  const files = untar(gunzipSync(tarball), ["package/package.json", "package/dist/xlsx.full.min.js", "package/LICENSE"]);
  const pkgRaw = files.get("package/package.json");
  const packed = files.get("package/dist/xlsx.full.min.js");
  if (!pkgRaw || !packed) throw new Error("El paquete descargado no tiene la estructura esperada de SheetJS.");
  const pkg = JSON.parse(pkgRaw.toString("utf8"));
  if (pkg.name !== "xlsx" || pkg.version !== SHEETJS_VERSION) throw new Error(`El paquete declara ${pkg.name}@${pkg.version}, se esperaba xlsx@${SHEETJS_VERSION}.`);
  if (sha256(packed) !== sha256(script)) throw new Error("El script descargado no coincide con el del paquete oficial. No se instala.");
  if (!script.toString("utf8").includes(`"${SHEETJS_VERSION}"`)) throw new Error("El script no declara la versión esperada.");
  return { hash: sha256(script), license: files.get("package/LICENSE") || null, license_name: pkg.license || "" };
}

async function main() {
  console.log(`Descargando SheetJS ${SHEETJS_VERSION} desde cdn.sheetjs.com…`);
  const [tarball, script] = await Promise.all([download(TARBALL_URL), download(SCRIPT_URL)]);
  const { hash, license, license_name: licenseName } = verifyPackage({ tarball, script });
  const pinnedFile = path.join(VENDOR, "SHA256SUMS");
  if (existsSync(pinnedFile)) {
    const pinned = readFileSync(pinnedFile, "utf8").match(/^([a-f0-9]{64})\s+\*?xlsx\.full\.min\.js$/m)?.[1];
    if (pinned && pinned !== hash) throw new Error(`El hash (${hash}) no coincide con el registrado en SHA256SUMS (${pinned}). No se instala.`);
  }
  mkdirSync(VENDOR, { recursive: true });
  writeFileSync(path.join(VENDOR, "xlsx.full.min.js"), script);
  if (license) writeFileSync(path.join(VENDOR, "LICENSE"), license);
  writeFileSync(pinnedFile, `${hash}  xlsx.full.min.js\n`);
  writeFileSync(path.join(VENDOR, "SOURCE.json"), JSON.stringify({
    library: "SheetJS Community Edition",
    version: SHEETJS_VERSION,
    license: licenseName,
    sources: [TARBALL_URL, SCRIPT_URL],
    sha256: hash,
    tarballSha256: sha256(tarball),
    verifiedAt: new Date().toISOString(),
    verification: "El script independiente coincide byte a byte con package/dist/xlsx.full.min.js del paquete oficial.",
  }, null, 2) + "\n");
  console.log(`✔ SheetJS ${SHEETJS_VERSION} instalado en public/vendor/sheetjs/ (SHA-256 ${hash}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`✖ ${error.message}${error.cause?.code ? ` (${error.cause.code})` : ""}`);
    console.error("  Si no tenés conexión a cdn.sheetjs.com, el contador funciona igual con CSV; solo no podrá leer Excel.");
    process.exitCode = 1;
  });
}
