// Exportación CSV segura: UTF-8 con BOM (Excel lo abre bien), CRLF, comillas
// y neutralización de fórmulas (un valor que empieza con = + - @ tab o CR se
// prefija con ' para que Excel/Sheets no lo ejecute como fórmula).
const FORMULA_START = /^[=+\-@\t\r]/;

export function neutralizeCell(value) {
  const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
  return FORMULA_START.test(text) ? `'${text}` : text;
}

export function csvCell(value) {
  return `"${neutralizeCell(value).replace(/"/g, '""')}"`;
}

/** fields: [[clave, encabezado], ...] */
export function toCsv(rows, fields) {
  const head = fields.map(([, label]) => csvCell(label)).join(",");
  const body = rows.map((row) => fields.map(([key]) => csvCell(typeof key === "function" ? key(row) : row[key])).join(","));
  return "﻿" + [head, ...body].join("\r\n");
}

// Columnas de las tres descargas originales (se conservan, en el mismo orden).
// Al final se agregan "Fila en archivo" y "Estado".
export const LEGACY_DETAIL_FIELDS = [["n", "Fila"], ["user", "Usuario"], ["display", "Nombre visible"], ["date", "Fecha"], ["comment", "Comentario"], ["commentId", "Comment ID"], ["votes", "Votos detectados"]];
export const VALID_EXPORT_FIELDS = [...LEGACY_DETAIL_FIELDS, ["acceptedVotes", "Votos contados"], ["line", "Fila en archivo"], ["excludedVotes", "Votos excluidos por límite"], ["categoryLabel", "Estado"]];
export const INVALID_EXPORT_FIELDS = [...LEGACY_DETAIL_FIELDS, ["reason", "Motivo"], ["keptN", "Fila validada en su lugar"], ["keptVotes", "Votos validados en su lugar"], ["line", "Fila en archivo"], ["categoryLabel", "Estado"], ["excludedVotes", "Votos excluidos por límite"]];
export const MULTIPLE_EXPORT_FIELDS = [["user", "Usuario"], ["nickname", "Nombre visible"], ["count", "Comentarios con voto"], ["lines", "Filas"], ["comments", "Comentarios"], ["votes", "Votos detectados"]];
export const AUDIT_EXPORT_FIELDS = [["line", "Fila en archivo"], ["n", "Registro"], ["user", "Usuario"], ["display", "Nombre visible"], ["comment", "Comentario original"], ["matchedText", "Voto identificado"], ["votes", "Participantes reconocidos"], ["acceptedVotes", "Votos aceptados"], ["excludedVotes", "Votos excluidos"], ["categoryLabel", "Estado"], ["reason", "Motivo"], ["keptLine", "Fila que ya sumó el voto"], ["commentId", "Comment ID"], ["date", "Fecha"]];
export const RESULTS_EXPORT_FIELDS = [["rank", "Posición"], ["name", "Participante"], ["votes", "Votos válidos"], ["pctText", "Porcentaje"]];
