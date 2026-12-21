// Etapa 7 — El servidor de PRODUCCIÓN sigue exigiendo autenticación para el contador,
// aunque estén presentes las variables o encabezados del modo local.
// Requiere dependencias instaladas (npm install) y el cliente Prisma generado.
// No se conecta a ninguna base de datos real: usa una DATABASE_URL inválida.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const appRoot = process.env.TTC_APP_ROOT || fileURLToPath(new URL("../../", import.meta.url));
const ready = existsSync(path.join(appRoot, "node_modules", "express")) && existsSync(path.join(appRoot, "src", "generated", "prisma"));

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

test("producción: /conteo-tiktok exige sesión de administrador incluso con flags locales", { skip: ready ? false : "Instalá dependencias (npm install) para ejecutar esta prueba." }, async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: appRoot,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      PORT: String(port),
      APP_URL: `http://localhost:${port}`,
      DATABASE_URL: "postgresql://nadie:nada@127.0.0.1:1/inexistente",
      SESSION_SECRET: "x".repeat(40),
      DISCORD_CLIENT_ID: "1",
      DISCORD_CLIENT_SECRET: "x",
      DISCORD_REDIRECT_URI: `http://localhost:${port}/auth/callback`,
      ADMIN_DISCORD_ID: "1",
      IP_HASH_SECRET: "y".repeat(40),
      UPLOAD_DIR: mkdtempSync(path.join(tmpdir(), "ttc-uploads-")),
      TIKTOK_COUNTER_LOCAL_MODE: "true",
      TIKTOK_COUNTER_HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("El servidor de producción no arrancó")), 20000);
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("Servidor listo")) { clearTimeout(timer); resolve(); } });
      child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`El servidor terminó con código ${code}`)); });
    });
    const base = `http://127.0.0.1:${port}`;
    const forged = { "X-Forwarded-For": "127.0.0.1", "X-Tiktok-Counter-Local-Mode": "true", "X-Mode": "local", Host: `localhost:${port}` };
    for (const route of ["/conteo-tiktok", "/conteo-tiktok.html"]) {
      const plain = await fetch(base + route, { redirect: "manual" });
      assert.equal(plain.status, 401, `${route} sin sesión`);
      const withHeaders = await fetch(base + route, { redirect: "manual", headers: forged });
      assert.equal(withHeaders.status, 401, `${route} con encabezados falsificados`);
    }
    const runtime = await fetch(base + "/api/tiktok-counter/runtime");
    const body = await runtime.text();
    assert.ok(!/"mode"\s*:\s*"local"/.test(body), "producción no expone el modo local");
    const asset = await fetch(base + "/js/tiktok-counter/core/engine.js");
    assert.equal(asset.status, 200, "los módulos del contador se sirven como estáticos");
  } finally {
    child.kill();
  }
});
