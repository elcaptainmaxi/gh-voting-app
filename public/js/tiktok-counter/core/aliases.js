// Lista de participantes y variantes para el motor recomendado.
// Formato compatible con el original: una línea por participante,
// "Nombre: variante, variante". Diferencias (con aviso):
//  - Una línea sin ":" se toma como participante sin variantes extra (el original la ignoraba).
//  - Las líneas que empiezan con "#" son comentarios.
//  - Si una variante se repite en dos participantes, se conserva el primero y se avisa.
import { normalizeText, zeroToO } from "./normalize.js";

export function aliasKey(value, rules) {
  const text = normalizeText(value, rules);
  return rules.zeroAsO ? zeroToO(text) : text;
}

export function parseParticipants(text, rules) {
  const participants = [];
  const byName = new Map();
  const entries = [];
  const keyOwner = new Map();
  const warnings = [];
  const lines = String(text ?? "").split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) return;
    let name;
    let variants = [];
    if (line.includes(":")) {
      const [head, ...rest] = line.split(":");
      name = head.trim();
      variants = rest.join(":").split(",").map((v) => v.trim()).filter(Boolean);
    } else {
      name = line;
      warnings.push({ line: lineNumber, message: `Línea ${lineNumber}: "${name}" no tiene ":"; se toma como participante sin variantes adicionales.` });
    }
    if (!name) {
      warnings.push({ line: lineNumber, message: `Línea ${lineNumber}: falta el nombre antes de ":"; la línea se ignora.` });
      return;
    }
    const nameKey = aliasKey(name, rules);
    let participant = byName.get(nameKey);
    if (participant) {
      warnings.push({ line: lineNumber, message: `Línea ${lineNumber}: "${name}" ya estaba en la lista; se suman sus variantes a "${participant.name}".` });
    } else {
      participant = { name, variants: [], order: participants.length };
      byName.set(nameKey, participant);
      participants.push(participant);
    }
    for (const variant of [name, ...variants]) {
      const key = aliasKey(variant, rules);
      if (!key || !/[\p{L}\p{N}]/u.test(key)) continue;
      const owner = keyOwner.get(key);
      if (owner && owner !== participant) {
        warnings.push({ line: lineNumber, message: `Línea ${lineNumber}: la variante "${variant}" ya pertenece a "${owner.name}"; se mantiene en "${owner.name}".` });
        continue;
      }
      if (owner === participant) continue;
      keyOwner.set(key, participant);
      if (variant !== name) participant.variants.push(variant);
      entries.push({ key, participant: participant.name, source: variant });
    }
  });

  if (!participants.length) {
    const error = new Error("Agregá al menos un participante en la configuración.");
    error.code = "NO_PARTICIPANTS";
    throw error;
  }
  return { participants, entries, warnings };
}
