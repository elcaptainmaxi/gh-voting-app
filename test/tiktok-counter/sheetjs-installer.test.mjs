// Verificación del instalador de SheetJS (sin red): extracción del paquete y comprobaciones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { untar, verifyPackage, SHEETJS_VERSION } from "../../scripts/tiktok-counter-sheetjs.mjs";

function tar(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    const sum = header.reduce((s, b) => s + b, 0);
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const script = Buffer.from(`/* SheetJS */ var XLSX={version:"${SHEETJS_VERSION}"};`);
const pkg = JSON.stringify({ name: "xlsx", version: SHEETJS_VERSION, license: "Apache-2.0" });

test("extrae archivos de un .tar", () => {
  const files = untar(tar({ "package/a.txt": "hola", "package/b.txt": "chau" }), ["package/b.txt"]);
  assert.equal(files.get("package/b.txt").toString(), "chau");
  assert.equal(files.has("package/a.txt"), false);
});

test("acepta el paquete oficial cuando el script coincide byte a byte", () => {
  const tarball = gzipSync(tar({ "package/package.json": pkg, "package/dist/xlsx.full.min.js": script, "package/LICENSE": "Apache" }));
  const result = verifyPackage({ tarball, script });
  assert.match(result.hash, /^[a-f0-9]{64}$/);
  assert.equal(result.license_name, "Apache-2.0");
});

test("rechaza scripts alterados, versiones distintas o paquetes incompletos", () => {
  const good = gzipSync(tar({ "package/package.json": pkg, "package/dist/xlsx.full.min.js": script }));
  assert.throws(() => verifyPackage({ tarball: good, script: Buffer.concat([script, Buffer.from(";alert(1)")]) }), /no coincide/);
  const wrongVersion = gzipSync(tar({ "package/package.json": JSON.stringify({ name: "xlsx", version: "0.18.5" }), "package/dist/xlsx.full.min.js": script }));
  assert.throws(() => verifyPackage({ tarball: wrongVersion, script }), /se esperaba/);
  const incomplete = gzipSync(tar({ "package/package.json": pkg }));
  assert.throws(() => verifyPackage({ tarball: incomplete, script }), /estructura/);
});
