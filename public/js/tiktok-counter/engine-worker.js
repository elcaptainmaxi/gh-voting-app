// Web Worker (módulo) del motor de conteo: lee el CSV y cuenta fuera del hilo
// principal para que la interfaz no se congele con archivos grandes.
import { EngineHost, serializeError } from "./core/engine-host.js";

const host = new EngineHost();

self.addEventListener("message", (event) => {
  const { id, method, args } = event.data || {};
  try {
    if (typeof host[method] !== "function" || method.startsWith("_") || method === "constructor") throw new Error(`Método desconocido: ${method}`);
    const result = host[method](args || {});
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: serializeError(error) });
  }
});
