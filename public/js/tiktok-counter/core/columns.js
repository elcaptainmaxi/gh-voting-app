// Detección automática de la fila de encabezados y de las columnas relevantes.
// Cada columna recibe un puntaje por nombre (sinónimos en español e inglés,
// palabras que la descartan) y por contenido. Si la decisión no es clara, se
// marca como ambigua para pedir confirmación en la interfaz.
import { normalizeHeader, normalizeText } from "./normalize.js";
import { buildCodeRegex } from "./detect.js";

export const ROLES = Object.freeze(["comment", "user", "displayName", "commentId", "date"]);

export const ROLE_LABELS = Object.freeze({
  comment: "Comentario",
  user: "Usuario (identificador único)",
  displayName: "Nombre visible",
  commentId: "ID del comentario",
  date: "Fecha",
});

const SYNONYMS = {
  comment: { exact: ["comment", "comments", "comentario", "comentarios", "text", "texto", "comment text", "content", "contenido", "message", "mensaje", "comment content", "texto del comentario"], words: ["comment", "comentario", "text", "texto", "content", "contenido", "mensaje", "message"], reject: ["id", "date", "fecha", "time", "hora", "like", "likes", "reply", "replies", "respuesta", "count", "cantidad", "user", "usuario", "author", "autor", "nick", "name", "nombre", "url", "link", "language", "idioma"] },
  commentId: { exact: ["comment id", "commentid", "cid", "id comentario", "id del comentario", "comentario id", "id"], words: [], reject: ["video", "post", "aweme", "user", "usuario", "author", "autor", "reply to", "parent", "padre", "unique", "uid", "sec"] },
  user: { exact: ["username", "user name", "unique id", "uniqueid", "user id", "userid", "uid", "usuario", "nombre de usuario", "author unique id", "handle", "user", "author", "autor", "cuenta", "author id", "sec uid", "user unique id"], words: ["username", "unique", "usuario", "handle"], reject: ["nick", "display", "visible", "date", "fecha", "comment text", "texto", "avatar", "url", "link", "follower", "seguidores"] },
  displayName: { exact: ["nickname", "nick", "display name", "nombre visible", "author nickname", "name", "nombre", "apodo", "user nickname"], words: ["nickname", "nick", "display", "visible"], reject: ["user name", "username", "unique", "id", "date", "fecha", "avatar", "url"] },
  date: { exact: ["comment date", "date", "fecha", "created at", "create time", "time", "hora", "timestamp", "fecha de creacion", "published", "publicado", "fecha y hora", "comment time"], words: ["date", "fecha", "time", "hora", "timestamp"], reject: ["id"] },
};

const STRONG_USER_HEADERS = new Set(["username", "user name", "unique id", "uniqueid", "user id", "userid", "uid", "author unique id", "handle", "nombre de usuario", "sec uid", "user unique id"]);
const ALL_EXACT = new Set(Object.values(SYNONYMS).flatMap((s) => s.exact));
const EXCEL_ERRORS = new Set(["#N/A", "#VALUE!", "#REF!", "#DIV/0!", "#NUM!", "#NAME?", "#NULL!", "#GETTING_DATA", "#SPILL!", "#CALC!"]);

export function isSpreadsheetError(value) {
  return EXCEL_ERRORS.has(String(value ?? "").trim().toUpperCase());
}

function hasWord(header, word) {
  return new RegExp(`(^| )${word}( |$)`).test(header);
}

function nameScore(role, header) {
  const syn = SYNONYMS[role];
  if (!header) return { score: 0, reason: "" };
  if (role === "commentId") {
    const hasId = hasWord(header, "id") || header.endsWith("id");
    if (syn.reject.some((w) => hasWord(header, w) || header.startsWith(w))) return { score: -100, reason: "parece el ID de otra entidad" };
    if (header === "id") return { score: 70, reason: "encabezado \"ID\"" };
    if (syn.exact.includes(header)) return { score: 100, reason: "nombre exacto" };
    if (hasId && (hasWord(header, "comment") || hasWord(header, "comentario"))) return { score: 85, reason: "contiene comment + id" };
    return { score: 0, reason: "" };
  }
  let score = 0;
  let reason = "";
  const exactIndex = syn.exact.indexOf(header);
  if (exactIndex >= 0) {
    score = 100 - Math.min(exactIndex, 10);
    reason = "nombre exacto";
  } else if (syn.words.some((w) => hasWord(header, w))) {
    score = 55;
    reason = "nombre parecido";
  }
  if (score > 0 && exactIndex < 0 && syn.reject.some((w) => hasWord(header, w))) {
    score -= 80;
    reason = "nombre ambiguo";
  }
  if (role === "user" && STRONG_USER_HEADERS.has(header)) score += 5;
  return { score, reason };
}

function sampleColumn(rows, index, limit = 300) {
  const values = [];
  for (const row of rows) {
    if (row.empty) continue;
    const value = String(row.cells[index] ?? "").trim();
    if (value) values.push(value);
    if (values.length >= limit) break;
  }
  return values;
}

function contentScore(role, values, codeRegex, strongName = false) {
  if (!values.length) return { score: -40, reason: "columna vacía" };
  if (role === "comment") {
    const withCode = values.filter((v) => { codeRegex.lastIndex = 0; return codeRegex.test(normalizeText(v)); }).length / values.length;
    const withLetters = values.filter((v) => /\p{L}/u.test(v)).length / values.length;
    return { score: Math.round(withCode * 45 + withLetters * 10), ratio: withCode, reason: `${Math.round(withCode * 100)}% de celdas con el código` };
  }
  if (role === "commentId") {
    const distinct = new Set(values).size;
    const unique = distinct / values.length;
    const scientific = values.filter((v) => /^\d(\.\d+)?e[+-]?\d+$/i.test(v)).length / values.length;
    // Un ID de comentario puede tener algunos duplicados (justamente lo que se quiere detectar),
    // pero no puede ser casi siempre el mismo valor (como "Video ID").
    const minimum = strongName ? 0.3 : 0.8;
    if (values.length >= 3 && (distinct === 1 || unique < minimum)) return { score: -170, reason: `solo ${Math.round(unique * 100)}% de valores distintos` };
    return { score: 0, scientific, reason: "" };
  }
  return { score: 0, reason: "" };
}

/** Elige la fila de encabezados entre las primeras filas (la que más nombres conocidos tiene). */
export function detectHeaderRow(records, maxScan = 30) {
  let best = -1;
  let bestScore = 0;
  let firstNonEmpty = -1;
  for (let i = 0; i < Math.min(records.length, maxScan); i++) {
    const record = records[i];
    if (record.empty) continue;
    if (firstNonEmpty < 0) firstNonEmpty = i;
    const score = record.cells.filter((cell) => ALL_EXACT.has(normalizeHeader(cell))).length;
    if (score > bestScore) { best = i; bestScore = score; }
  }
  if (best < 0) return { index: Math.max(firstNonEmpty, 0), recognized: 0 };
  return { index: best, recognized: bestScore };
}

/**
 * Detecta columnas. Devuelve índices (o null), candidatos con puntaje, roles ambiguos y advertencias.
 * @param {string[]} headers encabezados originales
 * @param {{cells:string[], empty:boolean}[]} rows filas de datos (después del encabezado)
 */
export function detectColumns(headers, rows, { voteCode = "9009" } = {}) {
  const codeRegex = buildCodeRegex(voteCode);
  const normalized = headers.map((h) => normalizeHeader(h));
  const samples = headers.map((_, i) => sampleColumn(rows, i));
  const candidates = {};
  for (const role of ROLES) {
    candidates[role] = normalized.map((header, index) => {
      const byName = nameScore(role, header);
      const byContent = contentScore(role, samples[index], codeRegex, byName.score >= 85);
      return { index, header: headers[index], score: byName.score + byContent.score, nameScore: byName.score, contentRatio: byContent.ratio, scientific: byContent.scientific, reasons: [byName.reason, byContent.reason].filter(Boolean) };
    }).sort((a, b) => b.score - a.score || a.index - b.index);
  }

  const mapping = { comment: null, user: null, displayName: null, commentId: null, date: null };
  const used = new Set();
  const ambiguous = [];
  const warnings = [];

  // Comentario: por nombre o, si no hay nombre reconocible, por contenido.
  const commentCands = candidates.comment.filter((c) => (c.nameScore > 0 && c.score >= 50) || (c.contentRatio ?? 0) >= 0.2);
  if (commentCands.length) {
    const [top, second] = commentCands;
    mapping.comment = top.index;
    used.add(top.index);
    if (top.nameScore <= 0) {
      ambiguous.push("comment");
      warnings.push({ code: "COMMENT_BY_CONTENT", message: `No hay una columna llamada "Comentario"; se propone "${top.header || `Columna ${top.index + 1}`}" porque contiene el código de voto.` });
    } else if (second && top.score - second.score < 20) {
      ambiguous.push("comment");
      warnings.push({ code: "COMMENT_AMBIGUOUS", message: `Hay más de una columna que podría ser el comentario ("${top.header}" y "${second.header}").` });
    }
  } else {
    ambiguous.push("comment");
    warnings.push({ code: "COMMENT_MISSING", message: "No se encontró una columna de comentarios. Elegila manualmente." });
  }

  const pick = (role, minScore) => {
    const cand = candidates[role].find((c) => !used.has(c.index) && c.score >= minScore && c.nameScore > 0);
    if (cand) { mapping[role] = cand.index; used.add(cand.index); }
    return cand;
  };

  const idCand = pick("commentId", 60);
  if (idCand?.scientific > 0.1) {
    warnings.push({ code: "ID_SCIENTIFIC", message: "Los ID de comentario están en notación científica (Excel los redondeó). La detección de duplicados por ID puede no ser confiable." });
  }
  const rejectedId = candidates.commentId.find((c) => c.nameScore > 0 && c.score < 0 && c.reasons.some((r) => r.includes("valores distintos")));
  if (!idCand && rejectedId) {
    warnings.push({ code: "ID_NOT_UNIQUE", message: `La columna "${rejectedId.header}" parece un ID pero sus valores se repiten mucho; no se usa como ID de comentario.` });
  }
  pick("user", 50);
  pick("displayName", 50);
  pick("date", 50);

  let userKind = "none";
  if (mapping.user !== null) userKind = "unique";
  else if (mapping.displayName !== null) userKind = "display";

  if (userKind === "display") warnings.push({ code: "USER_DISPLAY_ONLY", message: "No hay columna de usuario único; se usa el nombre visible. El límite por usuario NO está garantizado (dos personas pueden tener el mismo nombre visible)." });
  if (userKind === "none") warnings.push({ code: "USER_MISSING", message: "No hay columna de usuario. No se puede aplicar el límite de votos por usuario." });
  if (mapping.commentId === null) warnings.push({ code: "ID_MISSING", message: "No hay columna de ID de comentario; los duplicados se detectan solo como filas idénticas." });

  return { mapping, userKind, candidates, ambiguous, warnings };
}

/** Resuelve el tipo de identificación de usuario para un mapeo dado (manual o automático). */
export function userKindOf(mapping) {
  if (mapping.user !== null && mapping.user !== undefined) return "unique";
  if (mapping.displayName !== null && mapping.displayName !== undefined) return "display";
  return "none";
}
