// Motor de conteo. Lo usan el Web Worker, el modo sin worker y las pruebas.
// Entrada: una tabla { records: [{ cells, line, empty }], ... } producida por
// parse-csv.js o por la lectura de Excel. Salida: resultados, auditoría y estadísticas.
//
// Dos motores:
//  - "original": ejecuta core/legacy.js sin cambios (preset "Reglas originales").
//  - "recommended": reglas nuevas configurables.
import { legacyCount, legacyParseAliases, LEGACY_ENGINE_VERSION } from "./legacy.js";
import { parseParticipants } from "./aliases.js";
import { compileMatcher } from "./detect.js";
import { detectColumns, detectHeaderRow, userKindOf, isSpreadsheetError, ROLES } from "./columns.js";
import { normalizeUserKey, normalizeText } from "./normalize.js";
import { parseCommentDate, detectDayFirst, unwrapExcelText } from "./dates.js";
import { computeResults } from "./tally.js";
import { sanitizeRules, ENGINE_VERSION } from "./rules.js";

export const CATEGORY_LABELS = Object.freeze({
  valid: "Válido",
  partial: "Parcialmente válido",
  invalid: "Inválido",
  duplicate: "Duplicado",
  limit: "Excede el límite",
});

export class MappingRequiredError extends Error {
  constructor(detection) {
    super("Hay que confirmar las columnas antes de contar.");
    this.code = "MAPPING_REQUIRED";
    this.detection = detection;
  }
}

/** Separa encabezados y filas de datos según la fila de encabezados elegida. */
export function splitTable(table, headerRow) {
  const records = table.records;
  const index = Number.isInteger(headerRow) && headerRow >= 0 && headerRow < records.length ? headerRow : detectHeaderRow(records).index;
  const headers = (records[index]?.cells || []).map((h) => String(h ?? "").trim());
  return { headerRow: index, headers, rows: records.slice(index + 1) };
}

/** Información para la vista previa y para el diálogo de columnas. */
export function describeTable(table, { headerRow, voteCode = "9009" } = {}) {
  const detectedHeader = detectHeaderRow(table.records);
  const { headerRow: chosen, headers, rows } = splitTable(table, headerRow ?? detectedHeader.index);
  const detection = detectColumns(headers, rows, { voteCode });
  const dataRows = rows.filter((r) => !r.empty);
  return {
    headerRow: chosen,
    detectedHeaderRow: detectedHeader.index,
    headerLine: table.records[chosen]?.line ?? 1,
    headers,
    sample: dataRows.slice(0, 8).map((r) => ({ line: r.line, cells: r.cells })),
    dataRowCount: dataRows.length,
    emptyRowCount: rows.length - dataRows.length,
    detection,
  };
}

function cleanMapping(mapping, headerCount) {
  const out = {};
  for (const role of ROLES) {
    const value = mapping?.[role];
    out[role] = Number.isInteger(value) && value >= 0 && value < headerCount ? value : null;
  }
  return out;
}

/**
 * Ejecuta el conteo.
 * @param {object} table tabla parseada
 * @param {object} options { participantsText, rules, mapping?, headerRow?, compareOriginal? }
 *   mapping: { comment, user, displayName, commentId, date } con índices de columna, o null para detección automática.
 */
export function runCount(table, { participantsText, rules: inputRules, mapping = null, headerRow = null, compareOriginal = false } = {}) {
  const rules = sanitizeRules(inputRules);
  const outcome = rules.engine === "original"
    ? runOriginal(table, participantsText, rules, mapping, headerRow)
    : runRecommended(table, participantsText, rules, mapping, headerRow);
  if (compareOriginal && rules.engine !== "original") {
    try {
      const legacy = runOriginal(table, participantsText, { ...rules, engine: "original" }, null, null);
      outcome.originalComparison = { results: legacy.results.map(({ name, votes }) => ({ name, votes })), validComments: legacy.stats.validComments };
    } catch (error) {
      outcome.originalComparison = { error: error.message };
    }
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// Motor original (envoltorio de legacy.js)
// ---------------------------------------------------------------------------
const CANONICAL_HEADERS = { comment: "Comment", user: "Username", displayName: "Nickname", date: "Comment Date", commentId: "Comment ID" };

function legacyCategory(reason) {
  if (reason.startsWith("Duplicado exacto")) return ["duplicate", "LEGACY_DUP_ID"];
  if (reason.startsWith("Voto repetido")) return ["limit", "LEGACY_REPEAT"];
  if (reason.startsWith("Reemplazado")) return ["limit", "LEGACY_REPLACED"];
  if (reason.startsWith("Mismo máximo")) return ["limit", "LEGACY_TIE"];
  if (reason.startsWith("No usa 9009")) return ["invalid", "LEGACY_NO_CODE"];
  return ["invalid", "LEGACY_NO_PARTICIPANT"];
}

function runOriginal(table, participantsText, rules, mapping, headerRowInput = null) {
  const manual = mapping && Object.values(mapping).some((v) => Number.isInteger(v));
  // Sin columnas manuales: exactamente como el original (primera fila no vacía = encabezados).
  // Con columnas manuales: se respeta la fila de encabezados elegida en la interfaz.
  const nonEmpty = manual && Number.isInteger(headerRowInput)
    ? [table.records[headerRowInput], ...table.records.slice(headerRowInput + 1)].filter((r) => r && !r.empty)
    : table.records.filter((r) => !r.empty);
  if (nonEmpty.length < 2) throw Object.assign(new Error("El archivo debe tener encabezados y al menos un comentario."), { code: "NO_DATA" });
  let headers = nonEmpty[0].cells.map((x) => String(x ?? "").trim());
  const dataRecords = nonEmpty.slice(1);
  let rows;
  if (manual) {
    const clean = cleanMapping(mapping, headers.length);
    const roles = ROLES.filter((role) => clean[role] !== null);
    rows = dataRecords.map((r) => Object.fromEntries(roles.map((role) => [CANONICAL_HEADERS[role], r.cells[clean[role]] ?? ""])));
    headers = roles.map((role) => CANONICAL_HEADERS[role]);
  } else {
    rows = dataRecords.map((r) => Object.fromEntries(headers.map((h, i) => [h, r.cells[i] ?? ""])));
  }
  const raw = legacyCount(rows, headers, participantsText, rules.namesBeforeCodeOnly);
  const lineOf = (n) => dataRecords[n - 1]?.line ?? null;
  const sourceOf = (n) => dataRecords[n - 1]?.source ?? 0;
  const toRecord = (item, status) => {
    const [category, reasonCode] = status === "valid" ? ["valid", "VALID"] : legacyCategory(item.reason);
    return {
      n: item.line,
      line: lineOf(item.line),
      source: sourceOf(item.line),
      user: item.user,
      display: item.nickname ?? "",
      date: item.date ?? "",
      comment: item.comment,
      commentId: item.id,
      votes: item.votes,
      acceptedVotes: status === "valid" ? item.votes : [],
      excludedVotes: [],
      matchedText: "",
      status,
      category,
      categoryLabel: CATEGORY_LABELS[category],
      reasonCode,
      reason: status === "valid" ? "" : item.reason,
      keptN: item.instead || "",
      keptLine: item.instead ? lineOf(item.instead) : "",
      keptSource: item.instead ? sourceOf(item.instead) : null,
      keptVotes: item.keptVotes || "",
      flags: [],
    };
  };
  const records = [...raw.valid.map((i) => toRecord(i, "valid")), ...raw.invalid.map((i) => toRecord(i, "rejected"))].sort((a, b) => a.n - b.n);
  const names = legacyParseAliases(participantsText).names;
  const votesByName = new Map(raw.results.map((r) => [r.name, r.votes]));
  const byReason = {};
  for (const record of records) if (record.status !== "valid") byReason[record.reasonCode] = (byReason[record.reasonCode] || 0) + 1;
  return {
    engine: "original",
    engineVersion: LEGACY_ENGINE_VERSION,
    rules,
    headerRow: table.records.indexOf(nonEmpty[0]),
    headers: nonEmpty[0].cells.map((x) => String(x ?? "").trim()),
    mapping: null,
    userKind: "legacy",
    participants: names,
    participantWarnings: [],
    warnings: [],
    results: computeResults(names, votesByName),
    records,
    multiple: raw.multiple,
    stats: buildStats(records, table.records.length - nonEmpty.length, raw.multiple.length),
    legacy: { raw },
  };
}

// ---------------------------------------------------------------------------
// Motor recomendado
// ---------------------------------------------------------------------------
function runRecommended(table, participantsText, rules, mappingInput, headerRowInput) {
  const parsed = parseParticipants(participantsText, rules);
  const matcher = compileMatcher(parsed, rules);
  const { headerRow, headers, rows } = splitTable(table, headerRowInput);
  const detection = detectColumns(headers, rows, { voteCode: rules.voteCode });
  const mapping = mappingInput ? cleanMapping(mappingInput, headers.length) : detection.mapping;
  if (mapping.comment === null) throw new MappingRequiredError(detection);
  const userKind = userKindOf(mapping);
  const warnings = mappingInput ? [] : [...detection.warnings];
  if (mappingInput) {
    if (userKind === "display") warnings.push({ code: "USER_DISPLAY_ONLY", message: "Se identifica a los usuarios por nombre visible: el límite por usuario NO está garantizado." });
    if (userKind === "none") warnings.push({ code: "USER_MISSING", message: "No hay columna de usuario. No se puede aplicar el límite de votos por usuario." });
    if (mapping.commentId === null && rules.detectDuplicates) warnings.push({ code: "ID_MISSING", message: "Sin columna de ID de comentario: los duplicados se detectan solo como filas idénticas." });
  }
  if (userKind === "none" && !rules.acceptMissingUser) {
    warnings.push({ code: "ALL_MISSING_USER", message: "Sin columna de usuario y con \"Aceptar votos sin usuario\" desactivado, todos los votos quedan rechazados. Elegí la columna de usuario o activá esa opción." });
  }

  const multiSource = (table.sources?.length || 1) > 1;
  // "45" o, si se unieron varias exportaciones, "45 del archivo 2".
  const place = (p) => (multiSource ? `${p.line} del archivo ${(p.source ?? 0) + 1}` : `${p.line}`);
  const kept = (p) => ({ keptN: p.n, keptLine: p.line, keptSource: p.source ?? 0 });
  const get = (record, role) => (mapping[role] === null ? "" : String(record.cells[mapping[role]] ?? ""));
  const records = [];
  const seenRows = new Map();
  const seenIds = new Map();
  // Límite por combinación (usuario, participante): clave "usuario\u0001participante" → filas que ya sumaron.
  const votesByUserParticipant = new Map();
  // Votos aceptados por usuario en todo el conteo (para el máximo total por usuario).
  const totalVotesByUser = new Map();
  // Primer comentario de cada usuario con un mismo texto normalizado (para distinguir repeticiones).
  const textsByUser = new Map();
  const usableByUser = new Map();
  const votesByName = new Map();

  // Número de registro (orden del archivo, como antes) para cada fila con datos.
  const numberOf = new Map();
  let counter = 0;
  for (const row of rows) if (!row.empty) numberOf.set(row, ++counter);

  // Orden de procesamiento: define qué votos se conservan cuando hay límites o duplicados
  // ("el primero" = el más antiguo por fecha, o el primero del archivo).
  const { processing, order } = processingOrder(rows, mapping, rules, warnings);

  for (const row of processing) {
    if (row.empty) {
      records.push(makeRecord({ n: null, line: row.line, source: row.source ?? 0, category: "invalid", reasonCode: "EMPTY_ROW", reason: "Fila vacía" }));
      continue;
    }
    const n = numberOf.get(row);
    const comment = get(row, "comment");
    const userRaw = get(row, "user");
    const display = get(row, "displayName");
    const commentId = unwrapExcelText(get(row, "commentId"));
    const base = { n, line: row.line, source: row.source ?? 0, user: userRaw, display, date: get(row, "date"), comment, commentId };
    const reject = (category, reasonCode, reason, extra = {}) => records.push(makeRecord({ ...base, ...extra, category, reasonCode, reason }));

    if (rules.detectDuplicates) {
      const rowKey = row.cells.join("\u0001");
      const firstRow = seenRows.get(rowKey);
      if (firstRow) {
        if (firstRow.source !== (row.source ?? 0)) reject("duplicate", "DUP_MERGED", `Ya incluido desde otra exportación (fila ${place(firstRow)})`, kept(firstRow));
        else reject("duplicate", "DUP_ROW", `Fila idéntica a la fila ${place(firstRow)}`, kept(firstRow));
        continue;
      }
      seenRows.set(rowKey, { n, line: row.line, source: row.source ?? 0 });
      if (commentId) {
        const firstId = seenIds.get(commentId);
        if (firstId) {
          if (firstId.source !== (row.source ?? 0)) reject("duplicate", "DUP_MERGED", `Ya incluido desde otra exportación (mismo ID de comentario, fila ${place(firstId)})`, kept(firstId));
          else reject("duplicate", "DUP_ID", `Mismo ID de comentario que la fila ${place(firstId)} (contenido distinto)`, kept(firstId));
          continue;
        }
        seenIds.set(commentId, { n, line: row.line, source: row.source ?? 0 });
      }
    }
    if (isSpreadsheetError(comment)) { reject("invalid", "UNPARSEABLE", `No se puede interpretar: la celda tiene un error de Excel (${comment.trim()})`); continue; }
    if (!comment.trim()) { reject("invalid", "MISSING_COMMENT", "Registro incompleto: el comentario está vacío"); continue; }

    const found = matcher.detect(comment);
    const matchedText = found.matches.map((m) => m.text).join(", ");
    if (!found.hasCode) { reject("invalid", "NO_CODE", `No contiene el código ${rules.voteCode}`); continue; }
    if (!found.votes.length) { reject("invalid", "NO_PARTICIPANT", `Contiene ${rules.voteCode} pero ningún participante reconocido${rules.namesBeforeCodeOnly ? " antes del código" : ""}`); continue; }

    let userKey = "";
    if (userKind === "unique") userKey = normalizeUserKey(userRaw);
    else if (userKind === "display") userKey = normalizeUserKey(display);
    const flags = [];
    if (found.votes.length > 1) flags.push("MULTI_PARTICIPANT");
    if (userKey) {
      if (!usableByUser.has(userKey)) usableByUser.set(userKey, []);
      usableByUser.get(userKey).push({ n, line: row.line, source: row.source ?? 0, user: userRaw || display, display, comment, votes: found.votes });
    }
    if (!userKey) {
      if (!rules.acceptMissingUser) { reject("invalid", "MISSING_USER", "Sin usuario identificado", { votes: found.votes, matchedText }); continue; }
      flags.push("NO_USER");
    }
    // Límites (solo para usuarios identificados), en el orden original del archivo y,
    // dentro de un comentario, en el orden en que se mencionan los participantes:
    //  1. por participante: un usuario suma como máximo N votos a cada participante;
    //  2. total: un usuario suma como máximo M votos contabilizables en todo el conteo.
    let acceptedVotes = found.votes;
    const excluded = [];
    if (userKey && (rules.limitPerUser || rules.limitTotalPerUser)) {
      acceptedVotes = [];
      const totalBefore = totalVotesByUser.get(userKey) || [];
      for (const participant of found.votes) {
        const prior = votesByUserParticipant.get(`${userKey}\u0001${participant}`) || [];
        if (rules.limitPerUser && prior.length >= rules.maxPerUser) {
          excluded.push({ participant, kind: "participant", line: prior[0].line, n: prior[0].n, source: prior[0].source });
        } else if (rules.limitTotalPerUser && totalBefore.length + acceptedVotes.length >= rules.maxTotalPerUser) {
          const reached = totalBefore[rules.maxTotalPerUser - 1] || { line: row.line, n, source: row.source ?? 0 };
          excluded.push({ participant, kind: "total", line: reached.line, n: reached.n, source: reached.source });
        } else {
          acceptedVotes.push(participant);
        }
      }
    }
    const textKey = normalizeText(comment, rules);
    const userTexts = userKey ? textsByUser.get(userKey) || new Map() : null;
    const previousText = userTexts?.get(textKey) || null;
    if (userTexts && !previousText) { userTexts.set(textKey, { n, line: row.line, source: row.source ?? 0 }); textsByUser.set(userKey, userTexts); }
    const perParticipantText = `${rules.maxPerUser} voto${rules.maxPerUser === 1 ? "" : "s"} por participante`;
    const totalText = `${rules.maxTotalPerUser} voto${rules.maxTotalPerUser === 1 ? "" : "s"} por usuario`;
    const describeExcluded = (e) => (e.kind === "total"
      ? `${e.participant} (el usuario ya sumó ${rules.maxTotalPerUser} voto${rules.maxTotalPerUser === 1 ? "" : "s"} en total; tope alcanzado en la fila ${place(e)})`
      : `${e.participant} (ya votado en la fila ${place(e)})`);
    const excludedText = excluded.map(describeExcluded).join(", ");
    const excludedNames = excluded.map((e) => e.participant);
    const kinds = new Set(excluded.map((e) => e.kind));
    const limitLabel = [kinds.has("participant") ? `el límite de ${perParticipantText}` : null, kinds.has("total") ? `el máximo total de ${totalText}` : null].filter(Boolean).join(" y ");
    if (!acceptedVotes.length) {
      const extra = { votes: found.votes, matchedText, excludedVotes: excludedNames, keptN: excluded[0].n, keptLine: excluded[0].line, keptSource: excluded[0].source, keptVotes: excludedNames.join(", "), userKey, flags };
      if (rules.detectDuplicates && previousText && kinds.has("participant") && !kinds.has("total")) {
        reject("duplicate", "DUP_USER_TEXT", `Comentario repetido: mismo usuario y mismo texto que la fila ${place(previousText)}; no suma votos nuevos`, extra);
      } else if (kinds.has("total") && !kinds.has("participant")) {
        reject("limit", "USER_TOTAL_LIMIT", `Excede el máximo total de ${totalText}: ${excludedText}`, extra);
      } else {
        reject("limit", "USER_LIMIT", `Excede ${limitLabel}: ${excludedText}`, extra);
      }
      continue;
    }
    for (const participant of acceptedVotes) {
      votesByName.set(participant, (votesByName.get(participant) || 0) + 1);
      if (userKey) {
        const key = `${userKey}\u0001${participant}`;
        const prior = votesByUserParticipant.get(key) || [];
        prior.push({ n, line: row.line, source: row.source ?? 0 });
        votesByUserParticipant.set(key, prior);
        const total = totalVotesByUser.get(userKey) || [];
        total.push({ n, line: row.line, source: row.source ?? 0 });
        totalVotesByUser.set(userKey, total);
      }
    }
    if (excluded.length) {
      records.push(makeRecord({ ...base, userKey, votes: found.votes, acceptedVotes, excludedVotes: excludedNames, matchedText, category: "partial", reasonCode: "PARTIAL", reason: `Parcialmente válido: suma a ${acceptedVotes.join(", ")}; se excluye ${excludedText} por ${limitLabel}`, keptN: excluded[0].n, keptLine: excluded[0].line, keptSource: excluded[0].source, keptVotes: excludedNames.join(", "), flags }));
    } else {
      records.push(makeRecord({ ...base, userKey, votes: found.votes, acceptedVotes, matchedText, category: "valid", reasonCode: "VALID", reason: "", flags }));
    }
  }

  // La auditoría se muestra siempre en el orden del archivo (y de las exportaciones, si se unieron varias).
  records.sort(byPosition);

  const multiple = [];
  for (const [, group] of usableByUser) {
    if (group.length < 2) continue;
    multiple.push({
      user: group[0].user,
      nickname: group[0].display,
      count: group.length,
      lines: group.map((g) => g.line).join(", "),
      comments: group.map((g) => g.comment).join(" || "),
      votes: group.map((g) => g.votes.join(", ")).join(" || "),
    });
  }
  const names = parsed.participants.map((p) => p.name);
  return {
    engine: "recommended",
    engineVersion: ENGINE_VERSION,
    rules,
    headerRow,
    headers,
    mapping,
    userKind,
    participants: names,
    participantWarnings: parsed.warnings,
    warnings,
    order,
    sources: summarizeSources(table, records),
    results: computeResults(names, votesByName),
    records,
    multiple,
    stats: buildStats(records, 0, multiple.length),
  };
}

function byPosition(a, b) {
  return (a.source ?? 0) - (b.source ?? 0) || (a.line ?? 0) - (b.line ?? 0);
}

/** Resumen por exportación cuando se unieron varias: cuántos comentarios nuevos aportó cada una. */
function summarizeSources(table, records) {
  if (!table.sources || table.sources.length < 2) return null;
  return table.sources.map((src, index) => {
    const own = records.filter((r) => r.source === index && r.reasonCode !== "EMPTY_ROW");
    return {
      index,
      name: src.name,
      rows: own.length,
      alreadyIncluded: own.filter((r) => r.reasonCode === "DUP_MERGED").length,
      // Comentarios distintos que aporta este archivo (sin los repetidos dentro del mismo archivo).
      added: own.filter((r) => !["DUP_MERGED", "DUP_ROW", "DUP_ID"].includes(r.reasonCode)).length,
      validComments: own.filter((r) => r.status === "valid").length,
    };
  });
}

/**
 * Ordena las filas para el conteo. Con countOrder = "date", las filas con fecha
 * legible van primero, de la más antigua a la más reciente (empates: orden del archivo);
 * las filas sin fecha legible van después, en el orden del archivo.
 */
function processingOrder(rows, mapping, rules, warnings) {
  if (rules.countOrder !== "date") return { processing: rows, order: { mode: "file" } };
  if (mapping.date === null) {
    warnings.push({ code: "DATE_MISSING", message: "Se eligió contar por fecha, pero el archivo no tiene columna de fecha: los votos se deciden por el orden del archivo." });
    return { processing: rows, order: { mode: "file", fallback: true } };
  }
  const values = rows.filter((r) => !r.empty).map((r) => String(r.cells[mapping.date] ?? ""));
  const { dayFirst, ambiguous, conflicting } = detectDayFirst(values, rules.ambiguousDates);
  const stamps = new Map();
  let undated = 0;
  rows.forEach((row, index) => {
    if (row.empty) return;
    const value = parseCommentDate(row.cells[mapping.date], { dayFirst });
    stamps.set(row, { value, index });
    if (value === null) undated += 1;
  });
  if (undated === values.length) {
    warnings.push({ code: "DATE_UNREADABLE", message: "No se pudo interpretar ninguna fecha de la columna de fecha: los votos se deciden por el orden del archivo." });
    return { processing: rows, order: { mode: "file", fallback: true } };
  }
  if (undated) warnings.push({ code: "DATE_PARTIAL", message: `${undated} fila${undated === 1 ? "" : "s"} con fecha vacía o ilegible: se ${undated === 1 ? "procesa" : "procesan"} después de las filas con fecha, en el orden del archivo.` });
  if (conflicting) warnings.push({ code: "DATE_CONFLICT", message: `La columna de fecha mezcla formatos día/mes y mes/día; se interpretan como ${dayFirst ? "día/mes" : "mes/día"}. Revisá el archivo.` });
  else if (ambiguous) warnings.push({ code: "DATE_AMBIGUOUS", message: `Las fechas no permiten distinguir día y mes (por ejemplo 03/11); se interpretan como ${dayFirst ? "día/mes (03/11 = 3 de noviembre)" : "mes/día (03/11 = 11 de marzo)"}. Podés cambiarlo en Configuración.` });
  const dataRows = rows.filter((r) => !r.empty).sort((a, b) => {
    const x = stamps.get(a);
    const y = stamps.get(b);
    if (x.value !== null && y.value !== null && x.value !== y.value) return x.value - y.value;
    if ((x.value === null) !== (y.value === null)) return x.value === null ? 1 : -1;
    return x.index - y.index;
  });
  return { processing: [...dataRows, ...rows.filter((r) => r.empty)], order: { mode: "date", dayFirst, undated } };
}

function makeRecord(fields) {
  const category = fields.category;
  return {
    n: fields.n ?? null,
    line: fields.line ?? null,
    source: fields.source ?? 0,
    user: fields.user ?? "",
    userKey: fields.userKey ?? "",
    display: fields.display ?? "",
    date: fields.date ?? "",
    comment: fields.comment ?? "",
    commentId: fields.commentId ?? "",
    votes: fields.votes ?? [],
    acceptedVotes: fields.acceptedVotes ?? (category === "valid" ? fields.votes ?? [] : []),
    excludedVotes: fields.excludedVotes ?? [],
    matchedText: fields.matchedText ?? "",
    status: category === "valid" || category === "partial" ? "valid" : "rejected",
    category,
    categoryLabel: CATEGORY_LABELS[category],
    reasonCode: fields.reasonCode,
    reason: fields.reason ?? "",
    keptN: fields.keptN ?? "",
    keptLine: fields.keptLine ?? "",
    keptSource: fields.keptSource ?? null,
    keptVotes: fields.keptVotes ?? "",
    flags: fields.flags ?? [],
  };
}

function buildStats(records, extraEmpty, usersWithMultiple) {
  // processed: registros de datos analizados (en el motor recomendado incluye filas vacías,
  // que se informan como rechazadas; en el original las filas vacías no son registros).
  const stats = { processed: records.length, validComments: 0, partial: 0, votes: 0, excludedVotes: 0, rejected: 0, invalid: 0, duplicates: 0, limited: 0, empty: extraEmpty, usersWithMultiple, byReason: {} };
  for (const record of records) {
    stats.excludedVotes += record.excludedVotes?.length || 0;
    if (record.status === "valid") {
      stats.validComments += 1;
      stats.votes += record.acceptedVotes.length;
      if (record.category === "partial") { stats.partial += 1; stats.byReason.PARTIAL = (stats.byReason.PARTIAL || 0) + 1; }
      continue;
    }
    stats.byReason[record.reasonCode] = (stats.byReason[record.reasonCode] || 0) + 1;
    stats.rejected += 1;
    if (record.reasonCode === "EMPTY_ROW") stats.empty += 1;
    if (record.category === "duplicate") stats.duplicates += 1;
    else if (record.category === "limit") stats.limited += 1;
    else stats.invalid += 1;
  }
  return stats;
}
