// Etapa 6 — Servidor local: solo loopback, solo con el flag explícito, lista cerrada de archivos.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveConfig, createCounterServer, resolvePublicFile, readEnvFile } from "../../scripts/tiktok-counter-local.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function request(port, { path = "/", method = "GET", host, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers: { Host: host ?? `localhost:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("configuración: exige TIKTOK_COUNTER_LOCAL_MODE=true exacto", () => {
  assert.throws(() => resolveConfig({}), /desactivado/);
  assert.throws(() => resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "TRUE" }), /desactivado/);
  assert.throws(() => resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "1" }), /desactivado/);
  assert.throws(() => resolveConfig({ NODE_ENV: "development" }), /desactivado/, "NODE_ENV=development solo no alcanza");
  assert.deepEqual(resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true" }), { host: "127.0.0.1", port: 3100 });
});

test("configuración: se niega en producción y fuera de loopback", () => {
  assert.throws(() => resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", NODE_ENV: "production" }), /producción/);
  assert.throws(() => resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", RAILWAY_ENVIRONMENT: "production" }), /producción/);
  for (const host of ["0.0.0.0", "::", "192.168.0.10", "10.0.0.5", "mi-pc.local", "127.0.0.2"]) {
    assert.throws(() => resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", TIKTOK_COUNTER_HOST: host }), /no está permitido/, host);
  }
  assert.equal(resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", TIKTOK_COUNTER_HOST: "localhost" }).host, "127.0.0.1");
  assert.equal(resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", TIKTOK_COUNTER_HOST: "::1" }).host, "::1");
  assert.throws(() => resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", TIKTOK_COUNTER_PORT: "80" }), /no es válido/);
  assert.equal(resolveConfig({ TIKTOK_COUNTER_LOCAL_MODE: "true", TIKTOK_COUNTER_PORT: "4000" }).port, 4000);
});

test("contador-local.ini del proyecto activa el modo local en el puerto 3100 y solo en loopback", () => {
  const env = readEnvFile(fileURLToPath(new URL("../../contador-local.ini", import.meta.url)));
  assert.equal(env.TIKTOK_COUNTER_LOCAL_MODE, "true");
  assert.deepEqual(resolveConfig(env), { host: "127.0.0.1", port: 3100 });
});

test("lista cerrada de archivos y bloqueo de rutas fuera de public/js/tiktok-counter", () => {
  assert.ok(resolvePublicFile("/conteo-tiktok.html"));
  assert.ok(resolvePublicFile("/js/tiktok-counter/core/engine.js"));
  for (const bad of ["/js/tiktok-counter/../../../.env", "/js/tiktok-counter/./core/engine.js", "/js/tiktok-counter//x.js", "/js/tiktok-counter/core\\..\\x.js", "/js/admin.js", "/src/server.js", "/.env", "/contador-local.ini", "/package.json", "/js/tiktok-counter/core/engine.mjs", "/admin.html"]) {
    assert.equal(resolvePublicFile(bad), null, bad);
  }
});

test("servidor: escucha solo en 127.0.0.1, sirve el contador y rechaza el resto", async () => {
  const port = await freePort();
  const server = createCounterServer({ port });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  try {
    assert.equal(server.address().address, "127.0.0.1");
    const page = await request(port, { path: "/conteo-tiktok.html" });
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.match(page.headers["content-security-policy"], /default-src 'self'/);
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.match(page.body, /conteo-tiktok\.js/);
    assert.doesNotMatch(page.body, /discord/i, "la página no requiere Discord");

    const runtime = await request(port, { path: "/api/tiktok-counter/runtime" });
    assert.deepEqual(JSON.parse(runtime.body), { mode: "local" });
    const moduleFile = await request(port, { path: "/js/tiktok-counter/core/engine.js" });
    assert.equal(moduleFile.status, 200);
    assert.match(moduleFile.headers["content-type"], /javascript/);
    assert.equal((await request(port, { path: "/" })).status, 302);

    for (const path of ["/js/tiktok-counter/%2e%2e/%2e%2e/%2e%2e/contador-local.ini", "/js/tiktok-counter/..%2f..%2f..%2fpackage.json", "/src/server.js", "/api/me", "/auth/login", "/admin", "/api/admin/plates", "/uploads/x.png", "/.env"]) {
      assert.equal((await request(port, { path })).status, 404, path);
    }
    assert.equal((await request(port, { path: "/conteo-tiktok.html", method: "POST" })).status, 405);
    assert.equal((await request(port, { path: "/conteo-tiktok.html", host: "evil.example:" + port })).status, 421, "DNS rebinding");
    assert.equal((await request(port, { path: "/conteo-tiktok.html", host: "192.168.0.10:" + port })).status, 421);
    assert.equal((await request(port, { path: "/conteo-tiktok.html", host: `127.0.0.1:${port}` })).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("el modo local está aislado: no importa el servidor de producción, Prisma, PostgreSQL ni Discord", () => {
  const source = readFileSync(root + "scripts/tiktok-counter-local.mjs", "utf8");
  for (const forbidden of ["src/server", "prisma", "pg", "express", "discord", "axios"]) {
    assert.ok(!new RegExp(`from ["'][^"']*${forbidden}`, "i").test(source), `importa ${forbidden}`);
  }
  const server = readFileSync(root + "src/server.js", "utf8");
  assert.ok(!server.includes("TIKTOK_COUNTER_LOCAL_MODE"), "producción no debe leer el flag local");
  assert.match(server, /app\.get\(\["\/conteo-tiktok", "\/conteo-tiktok\.html"\], requireAuth, requireAdmin/, "la ruta de producción sigue protegida");
});
