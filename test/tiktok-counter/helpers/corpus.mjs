// Generador de CSV sintéticos con la forma de exportaciones de comentarios de TikTok.
// Produce casos variados: variantes de nombres, tildes, 9009 con espacios,
// comentarios con varios participantes, usuarios repetidos, Comment ID duplicados,
// celdas con comillas, separadores distintos y saltos de línea dentro de celdas.
import { rng } from "./random.mjs";

export const DEFAULT_PARTICIPANTS = "Hugo: hugo, hugoo, hugooo, huego\nTomás: tomas, tomás, tomaz, tomass\nRoma: roma, romaa, romma\nXeli: xeli, xelii, xely, xelly, xelli, xexi";

const NAME_FORMS = ["Hugo", "HUGO", "hugooo", "Huego", "Tomás", "tomas", "TOMAZ", "Roma", "r0ma", "romma", "Xeli", "xely", "XELLI", "aroma", "romántico", "Tomasito", "Ana"];
const CODE_FORMS = ["9009", "9 0 0 9", "9009!!", "al 9009", "19009", "90 09", "", "9oo9", "9009 9009"];
const FILLER = ["vamos", "fuerza", "🔥🔥", "te quiero", "no voten a", "y", "mi voto para", "jaja", ",", "\"comillas\"", "línea\npartida", "ñandú", "¡¡", "#team"];
const DATES = ["2026-11-03 21:15:02", "2026-11-03 21:16:40", "03/11/2026 21:00", "04/10/2026 21:00", "", "ayer", "2026-11-03T22:01:00Z"];

function comment(r) {
  const parts = [];
  const n = r.int(1, 4);
  for (let i = 0; i < n; i++) {
    const kind = r.int(0, 2);
    if (kind === 0) parts.push(r.pick(NAME_FORMS));
    else if (kind === 1) parts.push(r.pick(CODE_FORMS));
    else parts.push(r.pick(FILLER));
  }
  if (r.chance(0.55)) parts.push(r.pick(["9009", "al 9009", "9 0 0 9"]));
  if (r.chance(0.5)) parts.unshift(r.pick(NAME_FORMS));
  return parts.join(r.pick([" ", " ", "", "  "]));
}

function quote(value, delimiter) {
  const text = String(value);
  if (text.includes('"') || text.includes(delimiter) || text.includes("\n") || text.includes("\r")) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export const HEADER_SETS = [
  ["Comment ID", "Username", "Nickname", "Comment", "Comment Date", "Likes"],
  ["Usuario", "Nombre visible", "Comentario", "Fecha"],
  ["Unique ID", "Display Name", "Text", "Created At", "Comment Id"],
  ["Author", "Content", "Time"],
  ["Comment"],
];

export function makeCsv(seed, { rows = 60, delimiter = ",", headers = HEADER_SETS[0], bom = false, eol = "\n", blankLines = true } = {}) {
  const r = rng(seed);
  const users = Array.from({ length: Math.max(3, Math.floor(rows / 3)) }, (_, i) => r.pick(["ana", "Ana", "@ana", "beto", "carla_99", "dani", "eze", "fran", "gabi", "u" + i]));
  const lines = [headers.map((h) => quote(h, delimiter)).join(delimiter)];
  let lastId = 1000;
  for (let i = 0; i < rows; i++) {
    const id = r.chance(0.08) ? String(lastId) : String(++lastId);
    const record = headers.map((h) => {
      const key = h.toLowerCase();
      if (key.includes("id") && !key.includes("unique")) return id;
      if (["username", "usuario", "unique id", "author"].includes(key)) return r.chance(0.04) ? "" : r.pick(users);
      if (["nickname", "nombre visible", "display name"].includes(key)) return r.pick(["Ana 🌸", "Beto", "", "Carla"]);
      if (["comment", "comentario", "text", "content"].includes(key)) return comment(r);
      if (["comment date", "fecha", "created at", "time"].includes(key)) return r.pick(DATES);
      if (key === "likes") return String(r.int(0, 300));
      return "";
    });
    lines.push(record.map((v) => quote(v, delimiter)).join(delimiter));
    if (blankLines && r.chance(0.03)) lines.push("");
  }
  return (bom ? "﻿" : "") + lines.join(eol) + (r.chance(0.5) ? eol : "");
}
