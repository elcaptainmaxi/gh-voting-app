#!/usr/bin/env node
// Servidor LOCAL del contador de TikTok (npm run contador).
//
// - Sin dependencias: solo módulos de Node. No usa PostgreSQL, Prisma ni Discord.
// - Escucha exclusivamente en 127.0.0.1 o ::1 (no es accesible desde la red).
// - Solo arranca con TIKTOK_COUNTER_LOCAL_MODE=true (en contador-local.ini o en el entorno)
//   y se niega a arrancar si detecta un entorno de producción.
// - Sirve únicamente los archivos del contador (lista cerrada) y valida el
//   encabezado Host para impedir ataques de DNS rebinding.
// - Ningún encabezado HTTP enviado por el cliente puede cambiar el modo.
// El servidor de producción (src/server.js) no lee ninguna de estas variables.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const ENV_FILE = path.join(ROOT, "contador-local.ini");
export const PAGE_PATH = "/conteo-tiktok.html";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"]);

const EXACT_FILES = new Map([
  ["/conteo-tiktok.html", "conteo-tiktok.html"],
  ["/css/tiktok-counter.css", "css/tiktok-counter.css"],
  ["/js/conteo-tiktok.js", "js/conteo-tiktok.js"],
  ["/assets/ghnylogo.png", "assets/ghnylogo.png"],
  ["/vendor/sheetjs/xlsx.full.min.js", "vendor/sheetjs/xlsx.full.min.js"],
]);
const MODULE_DIR = "/js/tiktok-counter/";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".json": "application/json; charset=utf-8" };

const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cache-Control": "no-store",
};

/** Lee un archivo de configuración simple (CLAVE=valor). Las variables del entorno tienen prioridad. */
export function readEnvFile(file = ENV_FILE) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || line.trim().startsWith("#")) continue;
    out[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** Valida la configuración. Lanza un error explicativo si no es seguro arrancar. */
export function resolveConfig(env) {
  if (env.TIKTOK_COUNTER_LOCAL_MODE !== "true") {
    throw new Error("Modo local desactivado. Para usar el contador local, TIKTOK_COUNTER_LOCAL_MODE debe ser exactamente \"true\" (ver contador-local.ini).");
  }
  if (env.NODE_ENV === "production" || Object.keys(env).some((key) => key.startsWith("RAILWAY_"))) {
    throw new Error("Se detectó un entorno de producción (NODE_ENV=production o variables de Railway). El modo local del contador no puede ejecutarse ahí.");
  }
  const rawHost = String(env.TIKTOK_COUNTER_HOST || "127.0.0.1").trim();
  const host = rawHost === "localhost" ? "127.0.0.1" : rawHost.replace(/^\[|\]$/g, "");
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`TIKTOK_COUNTER_HOST="${rawHost}" no está permitido. El modo local solo escucha en 127.0.0.1 o ::1.`);
  }
  const port = Number.parseInt(env.TIKTOK_COUNTER_PORT || "3100", 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`TIKTOK_COUNTER_PORT="${env.TIKTOK_COUNTER_PORT}" no es válido (usá un número entre 1024 y 65535).`);
  }
  return { host, port };
}

function allowedHostHeaders(port) {
  return new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

/** Traduce una URL a un archivo permitido dentro de public/, o null. */
export function resolvePublicFile(pathname) {
  if (EXACT_FILES.has(pathname)) return path.join(PUBLIC_DIR, EXACT_FILES.get(pathname));
  if (!pathname.startsWith(MODULE_DIR) || !pathname.endsWith(".js")) return null;
  const relative = pathname.slice(1);
  if (relative.includes("\\") || relative.includes("\0") || relative.split("/").some((part) => part === ".." || part === "." || part === "")) return null;
  const full = path.join(PUBLIC_DIR, ...relative.split("/"));
  const base = path.join(PUBLIC_DIR, "js", "tiktok-counter") + path.sep;
  return full.startsWith(base) ? full : null;
}

export function createCounterServer({ port }) {
  const allowedHosts = allowedHostHeaders(port);
  return http.createServer(async (req, res) => {
    try {
      const hostHeader = String(req.headers.host || "").toLowerCase();
      if (!allowedHosts.has(hostHeader)) return send(res, 421, "Host no permitido. Abrí el contador en http://localhost:" + port + PAGE_PATH);
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Método no permitido.", { Allow: "GET, HEAD" });
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, `http://${hostHeader}`).pathname);
      } catch {
        return send(res, 400, "URL inválida.");
      }
      if (pathname === "/" || pathname === "/conteo-tiktok") {
        res.writeHead(302, { ...SECURITY_HEADERS, Location: PAGE_PATH });
        return res.end();
      }
      if (pathname === "/api/tiktok-counter/runtime") {
        return send(res, 200, JSON.stringify({ mode: "local" }), { "Content-Type": "application/json; charset=utf-8" });
      }
      const file = resolvePublicFile(pathname);
      if (!file) return send(res, 404, "No encontrado.");
      let info;
      try { info = await stat(file); } catch { return send(res, 404, "No encontrado."); }
      if (!info.isFile()) return send(res, 404, "No encontrado.");
      const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
      const body = req.method === "HEAD" ? null : await readFile(file);
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": type, "Content-Length": info.size });
      return res.end(body);
    } catch (error) {
      console.error("Error del servidor local:", error);
      if (!res.headersSent) send(res, 500, "Error interno.");
      else res.end();
    }
  });
}

function openBrowser(url) {
  const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch { /* abrir el navegador es opcional */ }
}

export async function main(argv = process.argv.slice(2)) {
  const env = { ...readEnvFile(), ...process.env };
  let config;
  try {
    config = resolveConfig(env);
  } catch (error) {
    console.error(`\n✖ ${error.message}\n`);
    process.exitCode = 1;
    return null;
  }
  const server = createCounterServer(config);
  await new Promise((resolve) => {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") console.error(`\n✖ El puerto ${config.port} ya está en uso. Cerrá el otro programa o cambiá TIKTOK_COUNTER_PORT en contador-local.ini.\n`);
      else if (error.code === "EADDRNOTAVAIL") console.error(`\n✖ La dirección ${config.host} no está disponible en esta PC. Probá TIKTOK_COUNTER_HOST=127.0.0.1.\n`);
      else console.error("\n✖ No se pudo iniciar el servidor:", error.message, "\n");
      process.exitCode = 1;
      resolve();
    });
    server.listen(config.port, config.host, () => {
      const url = `http://localhost:${config.port}${PAGE_PATH}`;
      const sheetjs = existsSync(path.join(PUBLIC_DIR, "vendor", "sheetjs", "xlsx.full.min.js"));
      console.log("\n  Contador de TikTok · modo local");
      console.log(`  ➜ ${url}`);
      console.log(`  Escuchando solo en ${config.host === "::1" ? "[::1]" : config.host}:${config.port} (no accesible desde la red).`);
      console.log(sheetjs ? "  Excel (.xlsx/.xls): disponible." : "  Excel (.xlsx/.xls): NO disponible. Ejecutá \"npm run contador:sheetjs\" para instalar SheetJS oficial.");
      console.log("  Para detenerlo: Ctrl + C\n");
      if (argv.includes("--open")) openBrowser(url);
      resolve();
    });
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
