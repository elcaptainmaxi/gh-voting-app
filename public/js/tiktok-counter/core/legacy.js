// Algoritmo ORIGINAL del contador de TikTok (preset "Reglas originales").
//
// Este archivo reproduce, sin cambios de comportamiento, la lógica de
// public/js/conteo-tiktok.js anterior a la modernización. La única diferencia
// es de rendimiento: las expresiones regulares por variante se compilan una vez
// y se reutilizan (son regex sin flag "g", por lo que .test() no guarda estado).
//
// Las pruebas en test/tiktok-counter/legacy-regression.test.mjs comparan este
// módulo contra una copia textual del archivo original
// (test/tiktok-counter/fixtures/original-conteo-tiktok.js).
// NO modificar la semántica de este archivo: cualquier cambio rompe la
// garantía de "los CSV que ya funcionaban dan los mismos resultados".

export const LEGACY_ENGINE_VERSION = "legacy-1";

export const legacyNormCode = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
export const legacyNorm = (s) => legacyNormCode(s).replace(/0/g, "o").replace(/ı/g, "i");

export function legacyParseAliases(text) {
  const aliases = new Map();
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes(":")) continue;
    const [head, ...rest] = line.split(":");
    const name = head.trim();
    if (!name) continue;
    if (!names.includes(name)) names.push(name);
    for (const alias of [name, ...rest.join(":").split(",")]) {
      if (alias.trim()) aliases.set(legacyNorm(alias.trim()), name);
    }
  }
  if (!names.length) throw new Error("Agregá al menos un participante en la configuración.");
  return { aliases, names };
}

const boundaryCache = new Map();
function boundaryRegex(alias) {
  let regex = boundaryCache.get(alias);
  if (!regex) {
    regex = new RegExp("(^|[^a-zñ])" + alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-zñ]|$)");
    if (boundaryCache.size > 5000) boundaryCache.clear();
    boundaryCache.set(alias, regex);
  }
  return regex;
}

export function legacyDetect(comment, aliases, strict) {
  const raw = String(comment ?? "");
  const code = legacyNormCode(raw);
  const matches = [...code.matchAll(/9\s*0\s*0\s*9/g)];
  if (!matches.length && !code.replace(/\s+/g, "").includes("9009")) return { votes: [], reason: "No usa 9009 correctamente" };
  const zones = strict
    ? (matches.length ? matches.map((m) => raw.slice(0, m.index)) : [raw.slice(0, code.replace(/\s+/g, "").indexOf("9009"))])
    : [raw];
  const found = [];
  for (const zone of zones) {
    const n = legacyNorm(zone);
    const compact = n.replace(/[^a-zñ0-9]/g, "");
    for (const [alias, candidate] of aliases) {
      const ac = alias.replace(/[^a-zñ0-9]/g, "");
      if (!ac) continue;
      if (boundaryRegex(alias).test(n) || compact.includes(ac)) if (!found.includes(candidate)) found.push(candidate);
    }
    for (const token of n.match(/[a-zñ]+/g) || []) {
      const candidate = aliases.get(token);
      if (candidate && !found.includes(candidate)) found.push(candidate);
    }
  }
  return { votes: found, reason: found.length ? "" : "No contiene candidato reconocido junto a 9009" };
}

export function legacyCsvRows(text, delimiter) {
  const rows = [];
  const row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && c === delimiter) {
      row.push(cell); cell = "";
    } else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x !== "")) rows.push([...row]);
      row.length = 0; cell = "";
    } else cell += c;
  }
  if (quoted) throw new Error("El archivo contiene comillas CSV sin cerrar.");
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

export function legacyDetectDelimiter(text) {
  const head = text.split(/\r?\n/, 1)[0];
  const choices = [",", ";", "\t"];
  const countOf = (d) => (head.match(new RegExp(d === "\t" ? "\\t" : d === ";" ? ";" : ",", "g")) || []).length;
  return choices.sort((a, b) => countOf(b) - countOf(a))[0];
}

export function legacyParseCsv(text) {
  text = text.replace(/^﻿/, "");
  const delimiter = legacyDetectDelimiter(text);
  const rows = legacyCsvRows(text, delimiter);
  if (rows.length < 2) throw new Error("El archivo debe tener encabezados y al menos un comentario.");
  const headers = rows.shift().map((x) => x.trim());
  return { headers, rows: rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""]))) };
}

export function legacyCol(headers, choices) {
  const lower = headers.map((x) => x.toLowerCase().trim());
  for (const c of choices) { const i = lower.indexOf(c.toLowerCase()); if (i >= 0) return headers[i]; }
  for (const c of choices) { const i = lower.findIndex((x) => x.includes(c.toLowerCase())); if (i >= 0) return headers[i]; }
  return null;
}

function compareRecent(a, b) {
  const x = Date.parse(a.date);
  const y = Date.parse(b.date);
  if (Number.isFinite(x) && Number.isFinite(y) && x !== y) return y - x;
  if (Number.isFinite(x) !== Number.isFinite(y)) return Number.isFinite(x) ? -1 : 1;
  return b.line - a.line;
}

export const LEGACY_COLUMN_CHOICES = Object.freeze({
  comment: ["Comment", "Text", "Comentario", "Comment Text", "Content"],
  user: ["Username", "Unique ID", "User", "Usuario", "Author Unique ID", "Author", "User Name"],
  nickname: ["Nickname", "Display Name", "Nombre visible", "Author Nickname", "Name"],
  date: ["Comment Date", "Date", "Created At", "Fecha", "Time"],
  id: ["Comment ID", "Comment Id", "ID", "comment_id", "Cid"],
});

export function legacyResolveColumns(headers) {
  return {
    comment: legacyCol(headers, LEGACY_COLUMN_CHOICES.comment),
    user: legacyCol(headers, LEGACY_COLUMN_CHOICES.user),
    nickname: legacyCol(headers, LEGACY_COLUMN_CHOICES.nickname),
    date: legacyCol(headers, LEGACY_COLUMN_CHOICES.date),
    id: legacyCol(headers, LEGACY_COLUMN_CHOICES.id),
  };
}

export function legacyCount(rows, headers, config, strict) {
  const { aliases, names } = legacyParseAliases(config);
  const { comment: c, user: u, nickname: nick, date, id } = legacyResolveColumns(headers);
  if (!c) throw new Error("No encontré una columna de comentarios (Comment, Text o Comentario).");
  const invalid = [];
  const usable = [];
  const seenIds = new Set();
  rows.forEach((r, i) => {
    const item = {
      line: i + 1,
      user: u ? String(r[u] ?? "") : "row_" + i,
      nickname: nick ? r[nick] : "",
      date: date ? r[date] : "",
      comment: String(r[c] ?? ""),
      id: id ? String(r[id] ?? "") : "",
    };
    const { votes, reason } = legacyDetect(item.comment, aliases, strict);
    item.votes = votes;
    if (item.id && seenIds.has(item.id)) { invalid.push({ ...item, reason: "Duplicado exacto en el CSV, mismo Comment ID", instead: "", keptVotes: "" }); return; }
    if (item.id) seenIds.add(item.id);
    if (!votes.length) { invalid.push({ ...item, reason, instead: "", keptVotes: "" }); return; }
    usable.push(item);
  });
  const groups = new Map();
  for (const item of usable) { if (!groups.has(item.user)) groups.set(item.user, []); groups.get(item.user).push(item); }
  const valid = [];
  const multiple = [];
  for (const [user, group] of groups) {
    if (group.length > 1) {
      multiple.push({
        user,
        nickname: group[0].nickname,
        count: group.length,
        lines: group.map((x) => x.line).join(", "),
        comments: group.map((x) => x.comment).join(" || "),
        votes: group.map((x) => x.votes.join(", ")).join(" || "),
      });
    }
    const max = Math.max(...group.map((x) => x.votes.length));
    if (max === 1) {
      const kept = new Map();
      for (const item of [...group].sort(compareRecent)) {
        const name = item.votes[0];
        if (!kept.has(name)) { kept.set(name, item); valid.push(item); } else invalid.push({ ...item, reason: "Voto repetido al mismo participante por el mismo usuario", instead: kept.get(name).line, keptVotes: name });
      }
    } else {
      const chosen = [...group].filter((x) => x.votes.length === max).sort(compareRecent)[0];
      valid.push(chosen);
      for (const item of group) {
        if (item !== chosen) invalid.push({ ...item, reason: item.votes.length < max ? `Reemplazado por comentario más completo del mismo usuario, de ${max} participantes` : "Mismo máximo de participantes; se conservó solo uno por desempate", instead: chosen.line, keptVotes: chosen.votes.join(", ") });
      }
    }
  }
  const totals = new Map(names.map((n) => [n, 0]));
  for (const item of valid) for (const vote of item.votes) totals.set(vote, totals.get(vote) + 1);
  return {
    results: [...totals].map(([name, votes]) => ({ name, votes })).sort((a, b) => b.votes - a.votes),
    valid: valid.sort((a, b) => a.line - b.line),
    invalid: invalid.sort((a, b) => a.line - b.line),
    multiple,
    duplicates: invalid.filter((x) => x.reason.startsWith("Duplicado exacto")).length,
  };
}
