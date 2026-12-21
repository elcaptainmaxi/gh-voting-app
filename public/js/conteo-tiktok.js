// Punto de entrada del contador de TikTok (módulo ES).
// La lógica vive en public/js/tiktok-counter/ (core: conteo; ui: interfaz).
// El algoritmo anterior se conserva en tiktok-counter/core/legacy.js (preset "Reglas originales").
import { start } from "./tiktok-counter/ui/app.js";

start().catch((error) => {
  const gate = document.getElementById("accessGate");
  if (gate) {
    gate.hidden = false;
    gate.textContent = `No se pudo iniciar el contador: ${error?.message || error}`;
  }
  console.error(error);
});
