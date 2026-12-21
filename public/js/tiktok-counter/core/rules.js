// Reglas de validación del conteo y presets.

export const ENGINE_VERSION = "recommended-4";

/** Reglas recomendadas (predeterminadas). */
export const RECOMMENDED_RULES = Object.freeze({
  engine: "recommended",
  voteCode: "9009",
  namesBeforeCodeOnly: false,
  ignoreCase: true,
  ignoreAccents: true,
  zeroAsO: true,
  detectDuplicates: true,
  limitPerUser: true,
  maxPerUser: 1,
  limitTotalPerUser: false,
  maxTotalPerUser: 10,
  acceptMissingUser: false,
  countOrder: "date",
  ambiguousDates: "dmy",
});

/**
 * Reglas originales: ejecutan el algoritmo anterior sin cambios (core/legacy.js).
 * Solo "namesBeforeCodeOnly" (el checkbox "Contar nombres únicamente antes de 9009") aplica.
 */
export const ORIGINAL_RULES = Object.freeze({
  ...RECOMMENDED_RULES,
  engine: "original",
  voteCode: "9009",
});

/** Reglas que solo existen en el motor recomendado (se deshabilitan con "Reglas originales"). */
export const RECOMMENDED_ONLY_RULES = ["voteCode", "ignoreCase", "ignoreAccents", "zeroAsO", "detectDuplicates", "limitPerUser", "maxPerUser", "limitTotalPerUser", "maxTotalPerUser", "acceptMissingUser", "countOrder", "ambiguousDates"];

export const MAX_PER_USER_LIMIT = 1000;
/** Rango permitido para el máximo de votos contabilizables por usuario (en total). */
export const MIN_TOTAL_PER_USER = 1;
export const MAX_TOTAL_PER_USER = 50;

export function isValidVoteCode(value) {
  return /^\d{2,12}$/.test(String(value ?? "").trim());
}

/** Devuelve reglas completas y coherentes, corrigiendo valores fuera de rango. */
export function sanitizeRules(input = {}) {
  const base = input.engine === "original" ? ORIGINAL_RULES : RECOMMENDED_RULES;
  const rules = { ...base };
  for (const key of Object.keys(RECOMMENDED_RULES)) {
    if (input[key] === undefined) continue;
    if (typeof RECOMMENDED_RULES[key] === "boolean") rules[key] = Boolean(input[key]);
  }
  rules.engine = input.engine === "original" ? "original" : "recommended";
  rules.voteCode = isValidVoteCode(input.voteCode) ? String(input.voteCode).trim() : base.voteCode;
  const max = Number.parseInt(input.maxPerUser, 10);
  rules.maxPerUser = Number.isFinite(max) ? Math.min(Math.max(max, 1), MAX_PER_USER_LIMIT) : base.maxPerUser;
  rules.countOrder = input.countOrder === "file" ? "file" : input.countOrder === "date" ? "date" : base.countOrder;
  rules.ambiguousDates = input.ambiguousDates === "mdy" ? "mdy" : input.ambiguousDates === "dmy" ? "dmy" : base.ambiguousDates;
  const total = Number.parseInt(input.maxTotalPerUser, 10);
  rules.maxTotalPerUser = Number.isFinite(total) ? Math.min(Math.max(total, MIN_TOTAL_PER_USER), MAX_TOTAL_PER_USER) : base.maxTotalPerUser;
  if (rules.engine === "original") rules.voteCode = "9009";
  return rules;
}

/** Nombre del preset que corresponde a unas reglas. */
export function presetOf(rules) {
  const clean = sanitizeRules(rules);
  if (clean.engine === "original") return "original";
  const differs = Object.keys(RECOMMENDED_RULES).some((key) => key !== "namesBeforeCodeOnly" && clean[key] !== RECOMMENDED_RULES[key]);
  return differs || clean.namesBeforeCodeOnly !== RECOMMENDED_RULES.namesBeforeCodeOnly ? "custom" : "recommended";
}

export const PRESET_LABELS = Object.freeze({
  recommended: "Reglas recomendadas",
  original: "Reglas originales",
  custom: "Personalizado",
});

/** Descripción legible de las reglas (para historial y reportes). */
export function describeRules(rules) {
  const r = sanitizeRules(rules);
  if (r.engine === "original") {
    return [
      "Algoritmo original sin cambios",
      r.namesBeforeCodeOnly ? "Nombres solo antes de 9009" : "Nombres en todo el comentario",
    ];
  }
  return [
    `Código de voto: ${r.voteCode}`,
    r.namesBeforeCodeOnly ? `Nombres solo antes de ${r.voteCode}` : "Nombres en todo el comentario",
    r.ignoreCase ? "Ignora mayúsculas" : "Distingue mayúsculas",
    r.ignoreAccents ? "Ignora tildes" : "Distingue tildes",
    r.zeroAsO ? "0 se lee como o" : "0 distinto de o",
    r.detectDuplicates ? "Detecta duplicados" : "Sin detección de duplicados",
    r.limitPerUser ? `Máximo ${r.maxPerUser} voto${r.maxPerUser === 1 ? "" : "s"} por participante y usuario (se conservan los primeros)` : "Sin límite por usuario y participante",
    r.limitTotalPerUser ? `Máximo ${r.maxTotalPerUser} voto${r.maxTotalPerUser === 1 ? "" : "s"} contabilizable${r.maxTotalPerUser === 1 ? "" : "s"} por usuario en total` : "Sin máximo total por usuario",
    r.acceptMissingUser ? "Acepta votos sin usuario" : "Rechaza votos sin usuario",
    r.countOrder === "date" ? `Cuentan primero los comentarios más antiguos (por fecha; fechas ambiguas como ${r.ambiguousDates === "mdy" ? "mes/día" : "día/mes"})` : "Cuentan primero los comentarios según el orden del archivo",
  ];
}
