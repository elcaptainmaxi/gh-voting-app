// Controlador de la interfaz del contador de TikTok.
import { $, $$, h, clear, formatNumber, formatDateTime, formatBytes, clip, downloadText, debounce, prefersReducedMotion, confirmDialog, fileNameStamp } from "./dom.js";
import { loadPrefs, savePrefs, resetPrefs } from "./prefs.js";
import { openHistoryStore, addEntry, newId, sanitizeImportedEntry, HISTORY_SCHEMA } from "./history-store.js";
import { EngineClient, ExcelClient } from "./workers.js";
import { REASON_LABELS, CATEGORY_TONES, SECTION_TITLES, ROLE_HELP, KIND_LABELS, SETTINGS, TAG_LABELS } from "./labels.js";
import { RECOMMENDED_RULES, ORIGINAL_RULES, sanitizeRules, presetOf, PRESET_LABELS, describeRules, isValidVoteCode, MAX_PER_USER_LIMIT } from "../core/rules.js";
import { ROLES, ROLE_LABELS } from "../core/columns.js";
import { parseParticipants } from "../core/aliases.js";
import { legacyParseAliases, legacyNorm } from "../core/legacy.js";
import { normalizeSearch } from "../core/normalize.js";
import { DELIMITERS, LIMITS } from "../core/parse-csv.js";
import { formatPct, pctSumTenths } from "../core/tally.js";
import { unwrapExcelText } from "../core/dates.js";
import { toCsv, VALID_EXPORT_FIELDS, INVALID_EXPORT_FIELDS, MULTIPLE_EXPORT_FIELDS, AUDIT_EXPORT_FIELDS, RESULTS_EXPORT_FIELDS } from "../core/exports.js";

const SPREADSHEET_EXTS = ["xlsx", "xls", "xlsm", "xlsb", "ods"];
const TEXT_EXTS = ["csv", "tsv", "txt"];
const PAGE_SIZE = 100;
const engine = new EngineClient();
const excel = new ExcelClient();

const state = {
  mode: "local",
  prefs: null,
  section: "import",
  file: null,
  source: null,
  headerRow: null,
  delimiter: null,
  sheetName: null,
  mapping: null,
  mappingManual: false,
  outcome: null,
  firstCountDone: false,
  recalculated: false,
  lastCountTrigger: null,
  importEntryId: null,
  historyStore: null,
  history: [],
  selectedHistoryId: null,
  audit: { tab: "all", search: "", reason: "", participant: "", page: 0 },
  countSeq: 0,
  busy: false,
  pendingTrigger: null,
};
const searchIndex = new WeakMap();

// ---------------------------------------------------------------------------
// Arranque y acceso
// ---------------------------------------------------------------------------
async function detectMode() {
  try {
    const response = await fetch("/api/tiktok-counter/runtime", { headers: { Accept: "application/json" }, cache: "no-store", credentials: "same-origin" });
    if (response.ok && (response.headers.get("content-type") || "").includes("application/json")) {
      const data = await response.json();
      if (data?.mode === "local") return { mode: "local" };
    }
  } catch { /* producción o sin servidor local */ }
  // Producción: el servidor ya protege esta página (solo administradores). Se verifica también acá.
  const response = await fetch("/api/me", { credentials: "include", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Iniciá sesión para acceder.");
  const data = await response.json();
  if (!data.user?.isAdmin) throw new Error("Acceso exclusivo para administradores.");
  return { mode: "production" };
}

export async function start() {
  const gate = $("#accessGate");
  try {
    const { mode } = await detectMode();
    state.mode = mode;
  } catch (error) {
    gate.textContent = `${error.message} `;
    gate.append(h("a", { href: "/auth/login?returnTo=%2Fconteo-tiktok", text: "Iniciar sesión" }));
    return;
  }
  gate.hidden = true;
  $("#app").hidden = false;
  const badge = $("#modeBadge");
  badge.dataset.mode = state.mode;
  badge.textContent = state.mode === "local" ? "Modo local · solo esta PC" : "Producción";
  $("#backToAdmin").hidden = state.mode !== "production";

  state.prefs = loadPrefs();
  $("#participants").value = state.prefs.participantsText;
  applyDisplayClasses();
  renderSettings();
  renderParticipantWarnings();
  updatePresetUI();
  bindEvents();
  showSection("import");
  renderResults();
  renderAudit();

  state.historyStore = await openHistoryStore();
  if (!state.historyStore.persistent) $("#historyNote").textContent += " Atención: este navegador no permite guardar el historial de forma permanente; se perderá al cerrar la página.";
  await refreshHistory();
}

// ---------------------------------------------------------------------------
// Navegación y estado general
// ---------------------------------------------------------------------------
function showSection(section) {
  state.section = section;
  for (const panel of $$("[data-section]")) panel.hidden = panel.dataset.section !== section;
  for (const button of $$("[data-nav]")) {
    if (button.dataset.nav === section) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  $("#sectionTitle").textContent = SECTION_TITLES[section];
}

function setStatus(element, tone, text) {
  if (!text) { element.hidden = true; element.textContent = ""; return; }
  element.hidden = false;
  element.dataset.tone = tone;
  element.textContent = text;
}

function savePreferences() {
  if (!savePrefs(state.prefs)) setStatus($("#globalStatus"), "warning", "No se pudieron guardar las preferencias en este navegador (almacenamiento bloqueado o lleno).");
}

function animationsOn() {
  return state.prefs.display.animations && !prefersReducedMotion();
}

function applyDisplayClasses() {
  document.body.classList.toggle("no-anim", !state.prefs.display.animations);
  $("#ranking").classList.toggle("hide-pct", !state.prefs.display.showPercentages);
  $("#ranking").classList.toggle("hide-bars", !state.prefs.display.showBars);
}

function updatePresetUI() {
  const preset = presetOf(state.prefs.rules);
  $("#presetPill").textContent = PRESET_LABELS[preset];
  for (const input of $$('input[name="preset"]')) {
    input.checked = input.value === preset;
    if (input.value === "custom") input.disabled = preset !== "custom";
  }
}

// ---------------------------------------------------------------------------
// Participantes
// ---------------------------------------------------------------------------
function participantDiagnostics(text, rules) {
  const warnings = [];
  if (rules.engine === "original") {
    try {
      const { aliases } = legacyParseAliases(text);
      const seen = new Map();
      text.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed && !line.includes(":")) warnings.push(`Línea ${index + 1}: sin ":", las Reglas originales la ignoran.`);
        if (!line.includes(":")) return;
        const [head, ...rest] = line.split(":");
        for (const alias of [head, ...rest.join(":").split(",")]) {
          const key = legacyNorm(alias.trim());
          if (!key) continue;
          if (seen.has(key) && seen.get(key) !== head.trim()) warnings.push(`La variante "${alias.trim()}" está en "${seen.get(key)}" y en "${head.trim()}": las Reglas originales usan la última.`);
          seen.set(key, head.trim());
        }
      });
      return { ok: aliases.size > 0, warnings };
    } catch (error) {
      return { ok: false, warnings: [error.message] };
    }
  }
  try {
    const parsed = parseParticipants(text, rules);
    return { ok: true, warnings: parsed.warnings.map((w) => w.message), count: parsed.participants.length };
  } catch (error) {
    return { ok: false, warnings: [error.message] };
  }
}

function renderParticipantWarnings() {
  const list = clear($("#participantWarnings"));
  const { warnings } = participantDiagnostics(state.prefs.participantsText, state.prefs.rules);
  for (const message of warnings) list.append(h("li", { text: message }));
}

const onParticipantsChanged = debounce(() => {
  state.prefs.participantsText = $("#participants").value;
  savePreferences();
  renderParticipantWarnings();
  if (state.source) recount("participants");
}, 450);

// ---------------------------------------------------------------------------
// Importación
// ---------------------------------------------------------------------------
async function sha256Hex(buffer) {
  if (!crypto?.subtle) return "";
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function detectFormat(name, buffer) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const head = new Uint8Array(buffer.slice(0, 8));
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  const isCfb = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
  const warnings = [];
  if (!SPREADSHEET_EXTS.includes(ext) && !TEXT_EXTS.includes(ext)) {
    if (!isZip && !isCfb) return { kind: "delimited", ext, label: "Texto delimitado", warnings: [{ message: `Extensión ".${ext}" desconocida; se intenta leer como CSV.` }] };
  }
  if (["xlsx", "xlsm", "xlsb", "ods"].includes(ext) && !isZip) {
    return { kind: "invalid", ext, label: `.${ext}`, warnings: [], error: `El archivo no es un Excel .${ext} válido: está dañado o tiene una extensión que no corresponde. Abrilo y guardalo de nuevo, o exportalo como CSV.` };
  }
  if (SPREADSHEET_EXTS.includes(ext) || isZip || isCfb) {
    if (TEXT_EXTS.includes(ext)) warnings.push({ message: `El archivo tiene extensión .${ext} pero su contenido es una planilla Excel; se lee como Excel.` });
    const realExt = SPREADSHEET_EXTS.includes(ext) ? ext : isCfb ? "xls" : "xlsx";
    const label = { xlsx: "Excel (.xlsx)", xlsm: "Excel con macros (.xlsm, macros ignoradas)", xlsb: "Excel binario (.xlsb)", xls: "Excel 97-2003 (.xls)", ods: "OpenDocument (.ods)" }[realExt];
    return { kind: "spreadsheet", ext: realExt, label, warnings };
  }
  return { kind: "delimited", ext, label: ext === "tsv" ? "TSV" : "CSV", warnings };
}

function describeError(error) {
  if (!error) return "Error desconocido.";
  if (error.code === "SHEETJS_MISSING") return error.message;
  return error.message || String(error);
}

async function readOneFile(file) {
  if (file.size === 0) throw new Error(`"${file.name}" está vacío.`);
  if (file.size > LIMITS.maxFileBytes) throw new Error(`"${file.name}" supera el límite de 30 MB.`);
  const buffer = await file.arrayBuffer();
  const format = detectFormat(file.name, buffer);
  if (format.kind === "invalid") throw Object.assign(new Error(format.error), { code: "EXCEL_UNREADABLE" });
  const sha256 = await sha256Hex(buffer);
  return { file, buffer, format, sha256 };
}

function sourceMeta(item) {
  return { name: item.file.name, size: item.file.size, sha256: item.sha256, format: item.format.label, kind: item.format.kind };
}

/** Nombre, tamaño, formato y huella del conteo (una exportación o varias unidas). */
async function finalizeFileMeta() {
  const sources = state.file.sources;
  const first = sources[0];
  const merged = sources.length > 1;
  state.file.name = merged ? `${sources.length} exportaciones unidas: ${sources.map((s) => s.name).join(", ")}` : first.name;
  state.file.size = sources.reduce((sum, s) => sum + s.size, 0);
  state.file.format = merged ? `${sources.length} exportaciones unidas (${[...new Set(sources.map((s) => s.format))].join(", ")})` : first.format;
  state.file.kind = merged ? "merged" : first.kind;
  state.file.sha256 = merged ? await sha256Hex(new TextEncoder().encode(sources.map((s) => s.sha256).sort().join("\n"))) : first.sha256;
  $("#dropTitle").textContent = merged ? `${sources.length} exportaciones unidas` : first.name;
  $("#dropSubtitle").textContent = merged ? sources.map((s) => s.name).join(" · ") : formatBytes(first.size);
}

async function loadIntoEngine(item, { append }) {
  const voteCode = state.prefs.rules.voteCode;
  const name = item.file.name;
  if (item.format.kind === "spreadsheet") {
    const book = await excel.call("open", { bytes: item.buffer }, { timeout: 90000 });
    if (append) return engine.call("appendRecords", { records: book.records, name, warnings: book.warnings, voteCode });
    state.sheetName = book.sheetName;
    state.file.sheets = book.sheets;
    return engine.call("loadRecords", { records: book.records, sheetName: book.sheetName, sheets: book.sheets, warnings: book.warnings, voteCode, name });
  }
  if (append) return engine.call("appendDelimited", { bytes: item.buffer, name, voteCode });
  const info = await engine.call("loadDelimited", { bytes: item.buffer, voteCode, name });
  state.delimiter = info.delimiter;
  return info;
}

/**
 * Importa uno o varios archivos. Con varios (o con "Agregar otra exportación"),
 * se unen en un solo conteo: los comentarios repetidos entre exportaciones se cuentan una sola vez.
 */
async function handleFiles(fileList, { append = false } = {}) {
  const files = [...(fileList || [])].filter(Boolean);
  if (!files.length || state.busy) return;
  if (append && !state.source) append = false;
  const status = $("#importStatus");
  state.busy = true;
  const problems = [];
  let rest = files;
  try {
    if (!append) {
      setStatus(status, "loading", `Leyendo ${files[0].name}…`);
      const first = await readOneFile(files[0]);
      clearCurrentCount({ keepFileInput: true });
      state.file = { sources: [], warnings: [...first.format.warnings] };
      state.source = await loadIntoEngine(first, { append: false });
      state.file.sources.push(sourceMeta(first));
      rest = files.slice(1);
    }
    for (const file of rest) {
      setStatus(status, "loading", `Uniendo ${file.name}…`);
      try {
        const item = await readOneFile(file);
        if (state.file.sources.some((s) => s.sha256 && s.sha256 === item.sha256)) { problems.push(`"${file.name}" es idéntico a un archivo ya importado; se omitió.`); continue; }
        state.source = await loadIntoEngine(item, { append: true });
        state.file.sources.push(sourceMeta(item));
        state.file.warnings.push(...item.format.warnings);
      } catch (error) {
        problems.push(`${file.name}: ${describeError(error)}`);
      }
    }
    await finalizeFileMeta();
    state.headerRow = state.source.headerRow;
    $("#resetBtn").disabled = false;
    $("#appendLabel").hidden = false;
    if (append) {
      // Un conjunto de datos distinto: se cuenta y se guarda como un conteo nuevo.
      state.firstCountDone = false;
      state.importEntryId = null;
      state.outcome = null;
    }
    const previous = state.history.find((entry) => state.file.sha256 && entry.file?.sha256 === state.file.sha256);
    state.file.previous = previous || null;
    const merged = state.file.sources.length > 1;
    const okText = merged ? `${state.file.sources.length} exportaciones unidas.` : "Archivo leído correctamente.";
    const message = [previous ? `${okText} Ya se contó antes (${formatDateTime(previous.createdAt)}): se registrará como reprocesamiento.` : okText, ...problems].join(" ");
    setStatus(status, problems.length ? "warning" : "success", message);
    await decideAndCount();
    if (problems.length) setStatus(status, "warning", `${$("#importStatus").textContent} — ${problems.join(" ")}`);
  } catch (error) {
    if (!state.source) {
      state.file = null;
      $("#resetBtn").disabled = true;
      $("#appendLabel").hidden = true;
      $("#dropTitle").textContent = "Elegí o arrastrá un archivo (o varias exportaciones)";
      $("#dropSubtitle").textContent = "El conteo empieza automáticamente al importar.";
    }
    setStatus(status, "error", describeError(error));
  } finally {
    state.busy = false;
    $("#appendInput").value = "";
  }
}

function needsMappingConfirmation() {
  if (state.mappingManual) return false;
  if (!state.prefs.import.autoDetectColumns) return true;
  if (state.prefs.rules.engine === "original") return false;
  const detection = state.source.detection;
  return detection.mapping.comment === null || detection.ambiguous.length > 0;
}

async function decideAndCount() {
  renderPreview();
  if (needsMappingConfirmation()) {
    showMapping(state.source.detection.mapping);
    setStatus($("#importStatus"), "warning", state.prefs.import.autoDetectColumns ? "Hay dudas sobre las columnas: confirmalas para contar." : "Detección automática desactivada: confirmá las columnas para contar.");
    return;
  }
  hideMapping();
  if (!state.prefs.import.autoProcess && !state.firstCountDone) {
    $("#countBtn").hidden = false;
    setStatus($("#importStatus"), "success", "Archivo listo. Presioná \"Contabilizar votos\".");
    return;
  }
  await runCountNow(state.firstCountDone ? "source" : "import");
}

async function runCountNow(trigger) {
  if (!state.source) return;
  const seq = ++state.countSeq;
  const status = $("#importStatus");
  setStatus(status, "loading", "Contando votos…");
  try {
    const outcome = await engine.call("count", {
      participantsText: state.prefs.participantsText,
      rules: state.prefs.rules,
      mapping: state.mappingManual ? state.mapping : null,
      headerRow: state.headerRow,
      compareOriginal: state.prefs.display.compareOriginal,
    }, { timeout: 120000 });
    if (seq !== state.countSeq) return;
    const isFirst = !state.firstCountDone;
    state.outcome = outcome;
    state.firstCountDone = true;
    state.recalculated = !isFirst && trigger !== "display";
    state.lastCountTrigger = trigger;
    $("#countBtn").hidden = true;
    state.audit.page = 0;
    renderPreview();
    renderResults({ animateFrom: true });
    renderAudit();
    renderSettings();
    setStatus(status, "success", `Conteo listo: ${formatNumber(outcome.stats.votes)} votos válidos de ${formatNumber(outcome.stats.processed)} registros.`);
    if (isFirst) {
      await recordHistory("import");
      showSection("results");
    } else if (trigger !== "display") {
      scheduleReprocessHistory(trigger);
    }
  } catch (error) {
    if (seq !== state.countSeq) return;
    if (error.code === "MAPPING_REQUIRED") {
      showMapping(error.detection?.mapping || state.source.detection.mapping);
      setStatus(status, "warning", "No se encontró la columna de comentarios: elegila para contar.");
      return;
    }
    setStatus(status, "error", describeError(error));
    if (/columna de comentarios/i.test(error.message)) showMapping(state.source.detection.mapping);
  }
}

const recount = debounce((trigger) => {
  if (!state.source) return;
  if (!state.firstCountDone) { decideAndCount(); return; }
  runCountNow(trigger);
}, 120);

function clearCurrentCount({ keepFileInput = false } = {}) {
  state.countSeq += 1;
  $("#appendLabel").hidden = true;
  state.file = null;
  state.source = null;
  state.headerRow = null;
  state.delimiter = null;
  state.sheetName = null;
  state.mapping = null;
  state.mappingManual = false;
  state.outcome = null;
  state.firstCountDone = false;
  state.recalculated = false;
  state.importEntryId = null;
  state.audit = { tab: "all", search: "", reason: "", participant: "", page: 0 };
  scheduleReprocessHistory.cancel?.();
  if (!keepFileInput) $("#fileInput").value = "";
  $("#auditSearch").value = "";
  $("#countBtn").hidden = true;
  hideMapping();
  $("#previewCard").hidden = true;
  renderResults();
  renderAudit();
}

async function resetCount() {
  const dialog = $("#resetDialog");
  let confirmed;
  if (dialog.showModal) {
    dialog.returnValue = "";
    dialog.showModal();
    confirmed = await new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true }));
  } else {
    confirmed = window.confirm("¿Reiniciar el conteo actual? No se borra el historial.");
  }
  if (!confirmed) return;
  clearCurrentCount();
  excel.reset();
  try { await engine.call("reset", {}); } catch { /* sin estado que limpiar */ }
  $("#dropTitle").textContent = "Elegí o arrastrá un archivo (o varias exportaciones)";
  $("#dropSubtitle").textContent = "El conteo empieza automáticamente al importar.";
  $("#resetBtn").disabled = true;
  setStatus($("#importStatus"), "", "");
  setStatus($("#globalStatus"), "success", "Conteo reiniciado. El historial y la configuración se conservaron. Podés importar otro archivo.");
  setTimeout(() => setStatus($("#globalStatus"), "", ""), 6000);
  showSection("import");
}

// ---------------------------------------------------------------------------
// Vista previa y columnas
// ---------------------------------------------------------------------------
function columnLabel(index, headers) {
  if (index === null || index === undefined) return "—";
  const letter = spreadsheetColumn(index);
  const header = headers[index];
  return header ? `${letter} · ${header}` : `Columna ${letter}`;
}

function spreadsheetColumn(index) {
  let n = index + 1;
  let out = "";
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

function currentMapping() {
  if (state.outcome?.mapping) return state.outcome.mapping;
  if (state.mappingManual && state.mapping) return state.mapping;
  return state.source?.detection.mapping || null;
}

function renderPreview() {
  const card = $("#previewCard");
  if (!state.source || !state.prefs.import.showPreview) { card.hidden = true; return; }
  card.hidden = false;
  const src = state.source;
  const facts = clear($("#previewFacts"));
  const fact = (label, value) => facts.append(h("div", { className: "fact" }, [h("span", { text: label }), h("strong", { text: value })]));
  fact(state.file.sources?.length > 1 ? "Exportaciones" : "Archivo", state.file.sources?.length > 1 ? `${state.file.sources.length} unidas` : state.file.name);
  fact("Formato detectado", state.file.format);
  if (src.kind === "delimited") {
    fact("Codificación", src.encoding || "—");
    fact("Separador", DELIMITERS[src.delimiter] || src.delimiter);
  } else {
    fact("Hoja", src.sheetName);
  }
  fact("Registros de datos", formatNumber(src.dataRowCount));
  fact("Filas vacías", formatNumber(src.emptyRowCount));
  fact("Encabezados en la fila", String(src.headerLine));
  fact("Tamaño", formatBytes(state.file.size));

  const mapping = currentMapping();
  const usingLegacy = state.prefs.rules.engine === "original" && !state.mappingManual;
  const columns = clear($("#previewColumns"));
  columns.append(h("thead", {}, h("tr", {}, [h("th", { text: "Dato" }), h("th", { text: "Columna" }), h("th", { text: "Detección" })])));
  const body = h("tbody");
  for (const role of ROLES) {
    const index = mapping?.[role];
    const candidate = src.detection.candidates[role]?.find((c) => c.index === index);
    let note = state.mappingManual ? "Elegida manualmente" : candidate ? candidate.reasons.join(" · ") || "Detectada" : "No encontrada";
    if (usingLegacy) note = "Reglas originales: detección del algoritmo anterior";
    body.append(h("tr", {}, [h("td", { text: ROLE_LABELS[role] }), h("td", { text: usingLegacy ? "(automática)" : columnLabel(index, src.headers) }), h("td", { text: note })]));
  }
  columns.append(body);

  const sample = clear($("#previewSample"));
  const headRow = h("tr", {}, [h("th", { className: "num", text: "Fila" }), ...src.headers.map((header, i) => h("th", { text: header || `Columna ${spreadsheetColumn(i)}` }))]);
  sample.append(h("thead", {}, headRow));
  const sampleBody = h("tbody");
  for (const row of src.sample) {
    sampleBody.append(h("tr", {}, [h("td", { className: "num", text: row.line }), ...src.headers.map((_, i) => h("td", { className: "clip" }, h("div", { text: clip(row.cells[i], 160) })))]));
  }
  sample.append(sampleBody);

  const warnings = clear($("#previewWarnings"));
  const all = [...(state.file.warnings || []), ...src.importWarnings, ...(state.outcome ? state.outcome.warnings : src.detection.warnings)];
  if (state.prefs.rules.engine === "original") all.push({ message: "Reglas originales activas: el conteo usa el algoritmo anterior (detección de columnas, coincidencias parciales y política por usuario originales)." });
  if (isMerged()) {
    state.file.sources.forEach((src, i) => {
      const summary = state.outcome?.sources?.[i];
      const detail = summary ? (i === 0 ? `${formatNumber(summary.added)} comentarios distintos` : `aporta ${formatNumber(summary.added)} comentarios nuevos; ${formatNumber(summary.alreadyIncluded)} ya estaban en exportaciones anteriores`) : formatBytes(src.size);
      warnings.append(h("li", { dataset: { level: "info" }, text: `Archivo ${i + 1}: ${src.name} — ${detail}` }));
    });
  }
  const seen = new Set();
  for (const warning of all) {
    if (seen.has(warning.message)) continue;
    seen.add(warning.message);
    warnings.append(h("li", { text: warning.message }));
  }
  if (!warnings.children.length) warnings.append(h("li", { dataset: { level: "info" }, text: "Sin advertencias." }));
}

function hideMapping() {
  $("#mappingCard").hidden = true;
}

function showMapping(proposed) {
  if (!state.source) return;
  const card = $("#mappingCard");
  card.hidden = false;
  const src = state.source;
  const controls = clear($("#sourceControls"));
  if (src.kind === "merged") {
    controls.append(h("p", { className: "hint", text: "Con varias exportaciones unidas no se puede cambiar el separador, la hoja ni la fila de encabezados (se usan los del primer archivo). Para cambiarlos, reiniciá el conteo e importá de nuevo." }));
  } else if (src.kind === "delimited") {
    const select = h("select", { id: "delimiterSelect" }, Object.entries(DELIMITERS).map(([value, label]) => h("option", { value, text: label, selected: value === src.delimiter })));
    select.addEventListener("change", () => changeSource({ delimiter: select.value }));
    controls.append(h("label", { className: "field" }, ["Separador", select]));
  } else if (src.sheets?.length) {
    const select = h("select", { id: "sheetSelect" }, src.sheets.map((sheet) => h("option", { value: sheet.name, text: `${sheet.name} (${formatNumber(sheet.rows)} filas${sheet.hidden ? ", oculta" : ""})`, selected: sheet.name === src.sheetName })));
    select.addEventListener("change", () => changeSource({ sheetName: select.value }));
    controls.append(h("label", { className: "field" }, ["Hoja", select]));
  }
  if (src.kind !== "merged") {
    const headerInput = h("input", { type: "number", min: "1", step: "1", value: String(src.headerLine), id: "headerRowInput" });
    headerInput.addEventListener("change", () => changeSource({ headerLine: Number(headerInput.value) }));
    controls.append(h("label", { className: "field" }, ["Fila de encabezados (número de fila del archivo)", headerInput]));
  }

  const fields = clear($("#mappingFields"));
  for (const role of ROLES) {
    const select = h("select", { dataset: { role } }, [
      h("option", { value: "", text: role === "comment" ? "— Elegí una columna —" : "— No usar —" }),
      ...src.headers.map((header, index) => h("option", { value: String(index), text: columnLabel(index, src.headers), selected: proposed?.[role] === index })),
    ]);
    fields.append(h("label", { className: "field", title: ROLE_HELP[role] }, [`${ROLE_LABELS[role]}${role === "comment" ? " *" : ""}`, select, h("small", { text: ROLE_HELP[role] })]));
  }
  const warnings = clear($("#mappingWarnings"));
  for (const warning of src.detection.warnings) warnings.append(h("li", { text: warning.message }));
  if (state.prefs.rules.engine === "original") warnings.append(h("li", { dataset: { level: "info" }, text: "Con Reglas originales, si confirmás columnas distintas a las detectadas, el algoritmo anterior usa las que elijas." }));
}

async function changeSource({ delimiter, sheetName, headerLine }) {
  const status = $("#importStatus");
  const voteCode = state.prefs.rules.voteCode;
  try {
    setStatus(status, "loading", "Actualizando vista previa…");
    if (delimiter) {
      state.source = await engine.call("reparseDelimited", { delimiter, voteCode });
      state.delimiter = delimiter;
      state.headerRow = state.source.headerRow;
    } else if (sheetName) {
      const book = await excel.call("sheet", { sheetName }, { timeout: 90000 });
      state.sheetName = sheetName;
      state.source = await engine.call("loadRecords", { records: book.records, sheetName, sheets: book.sheets, warnings: book.warnings, voteCode });
      state.headerRow = state.source.headerRow;
    } else if (headerLine) {
      const index = await engine.call("indexForLine", { line: headerLine });
      state.source = await engine.call("describe", { headerRow: index, voteCode });
      state.headerRow = state.source.headerRow;
    }
    state.mappingManual = false;
    state.pendingTrigger = "source";
    renderPreview();
    showMapping(state.source.detection.mapping);
    setStatus(status, "warning", "Vista previa actualizada. Revisá las columnas y confirmá para contar.");
  } catch (error) {
    setStatus(status, "error", describeError(error));
  }
}

function confirmMapping() {
  const mapping = {};
  for (const select of $$("#mappingFields select")) mapping[select.dataset.role] = select.value === "" ? null : Number(select.value);
  if (mapping.comment === null) {
    setStatus($("#importStatus"), "error", "Elegí la columna de comentarios.");
    return;
  }
  const used = Object.values(mapping).filter((v) => v !== null);
  if (new Set(used).size !== used.length) {
    setStatus($("#importStatus"), "error", "Una misma columna no puede usarse para dos datos distintos.");
    return;
  }
  state.mapping = mapping;
  state.mappingManual = true;
  hideMapping();
  if (!state.prefs.import.autoProcess && !state.firstCountDone) {
    renderPreview();
    $("#countBtn").hidden = false;
    setStatus($("#importStatus"), "success", "Columnas confirmadas. Presioná \"Contabilizar votos\".");
    return;
  }
  const trigger = state.firstCountDone ? state.pendingTrigger || "mapping" : "import";
  state.pendingTrigger = null;
  runCountNow(trigger);
}

function backToAutoMapping() {
  state.mappingManual = false;
  state.mapping = null;
  hideMapping();
  decideAndCount();
}

// ---------------------------------------------------------------------------
// Resultados
// ---------------------------------------------------------------------------
function animateNumber(element, from, to) {
  if (!animationsOn() || from === to || !Number.isFinite(from)) { element.textContent = formatNumber(to); return; }
  const startTime = performance.now();
  const duration = 650;
  const step = (now) => {
    const t = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    element.textContent = formatNumber(Math.round(from + (to - from) * eased));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderResults() {
  const outcome = state.outcome;
  const ranking = $("#ranking");
  const banner = clear($("#resultsBanner"));
  const stats = $("#statCards");
  $("#resultsEmpty").hidden = Boolean(outcome);
  $("#resultsActions").hidden = !outcome;
  $("#navResultsCount").textContent = outcome ? formatNumber(outcome.stats.votes) : "";
  if (!outcome) { clear(stats); clear(ranking); $("#pctNote").hidden = true; return; }

  banner.append(h("span", { className: "pill", text: `Archivo: ${state.file?.name || "—"}` }));
  if (outcome.sources) {
    const distinct = outcome.sources.reduce((sum, s) => sum + s.added, 0);
    banner.append(h("span", { className: "pill pill-blue", text: `${outcome.sources.length} exportaciones unidas · ${formatNumber(distinct)} comentarios distintos` }));
  }
  if (state.recalculated) banner.append(h("span", { className: "pill pill-blue", text: "Recalculado con la configuración actual" }));
  if (outcome.order?.mode === "date") banner.append(h("span", { className: "pill pill-green", text: "Límites decididos por fecha: cuentan primero los comentarios más antiguos" }));
  else if (outcome.engine === "recommended" && outcome.order?.fallback) banner.append(h("span", { className: "pill pill-orange", text: "Sin fechas legibles: límites decididos por orden del archivo" }));
  if (outcome.userKind === "display") banner.append(h("span", { className: "pill pill-orange", text: "Límite por usuario no garantizado (solo nombre visible)" }));
  if (outcome.userKind === "none") banner.append(h("span", { className: "pill pill-orange", text: "Sin columna de usuario" }));
  if (outcome.originalComparison?.error) banner.append(h("span", { className: "pill pill-red", text: `Reglas originales: ${outcome.originalComparison.error}` }));

  // Tarjetas
  const previous = new Map($$(".stat", stats).map((el) => [el.dataset.key, Number(el.dataset.value)]));
  clear(stats);
  const cards = [
    ["votes", "Votos válidos", outcome.stats.votes, "main", true],
    ["validComments", "Comentarios válidos", outcome.stats.validComments, "valid", state.prefs.history.showValidRejected],
    ["partial", "Parcialmente válidos", outcome.stats.partial || 0, "", outcome.engine !== "original"],
    ["rejected", "Rechazados", outcome.stats.rejected, "rejected", state.prefs.history.showValidRejected],
    ["processed", "Registros procesados", outcome.stats.processed, "", true],
    ["duplicates", "Duplicados", outcome.stats.duplicates, "", true],
    ["limited", outcome.engine === "original" ? "Repetidos del mismo usuario" : "Excedieron el límite", outcome.stats.limited, "", true],
    ["excludedVotes", "Votos excluidos por límite", outcome.stats.excludedVotes || 0, "", outcome.engine !== "original"],
  ];
  for (const [key, label, value, tone, visible] of cards) {
    if (!visible) continue;
    const strong = h("strong");
    stats.append(h("div", { className: "stat", dataset: { key, value: String(value), tone } }, [h("span", { text: label }), strong]));
    animateNumber(strong, previous.has(key) ? previous.get(key) : 0, value);
  }

  // Ranking con animación FLIP (First, Last, Invert, Play)
  const firstRects = new Map($$(".rank-item", ranking).map((el) => [el.dataset.key, el.getBoundingClientRect().top]));
  const previousVotes = new Map($$(".rank-item", ranking).map((el) => [el.dataset.key, Number(el.dataset.votes)]));
  const existing = new Map($$(".rank-item", ranking).map((el) => [el.dataset.key, el]));
  const rows = state.prefs.display.sortByVotes ? outcome.results : [...outcome.results].sort((a, b) => a.order - b.order);
  const original = new Map((outcome.originalComparison?.results || []).map((r) => [r.name, r.votes]));
  const fragment = document.createDocumentFragment();
  const fresh = !existing.size;
  for (const row of rows) {
    let item = existing.get(row.name);
    if (!item) {
      item = h("li", { className: "rank-item", dataset: { key: row.name } }, [
        h("span", { className: "rank-pos" }),
        h("span", { className: "rank-name" }),
        h("span", { className: "rank-figures" }, [h("span", { className: "rank-votes" }), h("span", { className: "rank-pct" }), h("span", { className: "rank-original" })]),
        h("span", { className: "rank-bar", "aria-hidden": "true" }, h("i")),
      ]);
    }
    existing.delete(row.name);
    item.dataset.rank = String(row.rank);
    item.dataset.votes = String(row.votes);
    $(".rank-pos", item).textContent = String(row.rank);
    const name = $(".rank-name", item);
    name.textContent = row.name;
    if (row.tied && row.votes > 0) name.append(h("small", { text: "empate" }));
    animateNumber($(".rank-votes", item), previousVotes.has(row.name) ? previousVotes.get(row.name) : 0, row.votes);
    $(".rank-pct", item).textContent = formatPct(row.pct);
    $(".rank-original", item).textContent = original.has(row.name) ? `Reglas originales: ${formatNumber(original.get(row.name))}` : "";
    item.setAttribute("aria-label", `Posición ${row.rank}: ${row.name}, ${row.votes} votos, ${formatPct(row.pct)}`);
    fragment.append(item);
  }
  ranking.replaceChildren(fragment);
  const sum = pctSumTenths(outcome.results);
  const note = $("#pctNote");
  note.hidden = !state.prefs.display.showPercentages || outcome.stats.votes === 0 || sum === 1000;
  note.textContent = `Los porcentajes suman ${formatPct(sum / 10)}: los participantes empatados muestran el mismo porcentaje y el redondeo no permite repartir la última décima.`;
  const bars = $$(".rank-bar > i", ranking);
  const applyBars = () => rows.forEach((row, i) => { bars[i].style.transform = `scaleX(${Math.max(0, Math.min(1, row.pct / 100))})`; });
  if (animationsOn()) {
    for (const item of $$(".rank-item", ranking)) {
      const before = firstRects.get(item.dataset.key);
      if (before === undefined) { if (fresh) item.classList.add("fade-in"); continue; }
      const delta = before - item.getBoundingClientRect().top;
      if (!delta) continue;
      item.style.transform = `translateY(${delta}px)`;
      item.style.transition = "none";
      requestAnimationFrame(() => {
        item.style.transition = "transform 0.5s cubic-bezier(0.2, 0.8, 0.2, 1)";
        item.style.transform = "";
      });
    }
    requestAnimationFrame(applyBars);
  } else {
    applyBars();
  }
}

// ---------------------------------------------------------------------------
// Auditoría
// ---------------------------------------------------------------------------
function searchBlob(record) {
  let blob = searchIndex.get(record);
  if (!blob) {
    blob = normalizeSearch([record.line, isMerged() ? `archivo ${record.source + 1}` : "", record.n, record.user, record.display, record.comment, record.reason, record.votes.join(" "), record.matchedText, record.commentId].join(" "));
    searchIndex.set(record, blob);
  }
  return blob;
}

/** Celda de votos: aceptados (✓) y excluidos por el límite (✗). */
function votesCell(record) {
  const accepted = record.acceptedVotes || [];
  const excluded = record.excludedVotes || [];
  const detected = record.votes || [];
  if (!detected.length) return h("span", { text: "—" });
  const parts = [];
  if (accepted.length) parts.push(h("div", { className: "vote-ok", text: `✓ ${accepted.join(", ")}` }));
  if (excluded.length) parts.push(h("div", { className: "vote-no", text: `✗ ${excluded.join(", ")} (límite)` }));
  if (!parts.length) parts.push(h("div", { className: "vote-no", text: `✗ ${detected.join(", ")}` }));
  return h("div", { title: `Detectados: ${detected.join(", ")}` }, parts);
}

function isMerged() {
  return (state.file?.sources?.length || 0) > 1;
}

/** "45" o, con varias exportaciones unidas, "45 · arch. 2". */
function placeLabel(line, source) {
  if (line === null || line === undefined || line === "") return "—";
  return isMerged() ? `${line} · arch. ${(source ?? 0) + 1}` : String(line);
}

function filteredRecords() {
  const outcome = state.outcome;
  if (!outcome) return [];
  const { tab, search, reason, participant } = state.audit;
  const needle = normalizeSearch(search);
  return outcome.records.filter((record) => {
    if (tab === "valid" && record.status !== "valid") return false;
    if (tab === "partial" && record.category !== "partial") return false;
    if (tab === "rejected" && record.status !== "rejected") return false;
    if (tab === "duplicate" && record.category !== "duplicate") return false;
    if (reason && record.reasonCode !== reason) return false;
    if (participant && !record.votes.includes(participant)) return false;
    if (needle && !searchBlob(record).includes(needle)) return false;
    return true;
  });
}

function renderAudit() {
  const outcome = state.outcome;
  const table = clear($("#auditTable"));
  const counts = { all: 0, valid: 0, partial: 0, rejected: 0, duplicate: 0 };
  if (outcome) {
    counts.all = outcome.records.length;
    for (const record of outcome.records) {
      if (record.status === "valid") counts.valid += 1; else counts.rejected += 1;
      if (record.category === "duplicate") counts.duplicate += 1;
      if (record.category === "partial") counts.partial += 1;
    }
  }
  for (const span of $$("[data-count]")) span.textContent = outcome ? formatNumber(counts[span.dataset.count]) : "";
  for (const button of $$("#auditTabs [role=tab]")) button.setAttribute("aria-selected", String(button.dataset.tab === state.audit.tab));
  $("#navAuditCount").textContent = outcome ? formatNumber(counts.rejected) : "";

  const reasonSelect = $("#auditReason");
  const currentReason = state.audit.reason;
  reasonSelect.replaceChildren(h("option", { value: "", text: "Todos los motivos" }));
  if (outcome) {
    reasonSelect.append(h("option", { value: "VALID", text: `Válido (${formatNumber(outcome.stats.validComments - (outcome.stats.partial || 0))})`, selected: currentReason === "VALID" }));
    for (const [code, total] of Object.entries(outcome.stats.byReason)) reasonSelect.append(h("option", { value: code, text: `${REASON_LABELS[code] || code} (${formatNumber(total)})`, selected: currentReason === code }));
  }
  const participantSelect = $("#auditParticipant");
  const currentParticipant = state.audit.participant;
  participantSelect.replaceChildren(h("option", { value: "", text: "Todos" }), ...(outcome?.participants || []).map((name) => h("option", { value: name, text: name, selected: currentParticipant === name })));

  if (!outcome) {
    table.append(h("tbody", {}, h("tr", {}, h("td", { text: "Todavía no hay registros procesados." }))));
    $("#auditPageInfo").textContent = "";
    $("#auditPrev").disabled = true;
    $("#auditNext").disabled = true;
    return;
  }
  const rows = filteredRecords();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  state.audit.page = Math.min(state.audit.page, pages - 1);
  const pageRows = rows.slice(state.audit.page * PAGE_SIZE, (state.audit.page + 1) * PAGE_SIZE);
  table.append(h("thead", {}, h("tr", {}, ["Fila", "Fecha", "Usuario", "Comentario", "Voto identificado", "Votos", "Estado", "Motivo", "Fila que ya sumó"].map((label, i) => h("th", { className: i === 0 || i === 8 ? "num" : "", text: label })))));
  const body = h("tbody");
  for (const record of pageRows) {
    body.append(h("tr", {}, [
      h("td", { className: "num", title: isMerged() ? state.file.sources[record.source]?.name : null, text: placeLabel(record.line, record.source) }),
      h("td", { className: "nowrap", text: unwrapExcelText(record.date) || "—" }),
      h("td", { className: "clip", title: record.display ? `Nombre visible: ${record.display}` : null }, h("div", { text: clip(record.user || (record.display ? `(sin usuario) ${record.display}` : "—"), 80) })),
      h("td", { className: "clip", title: clip(record.comment, 2000) }, h("div", { text: clip(record.comment, 400) || "—" })),
      h("td", { text: record.matchedText || "—" }),
      h("td", {}, votesCell(record)),
      h("td", {}, h("span", { className: `pill ${CATEGORY_TONES[record.category] || ""}`, text: record.categoryLabel })),
      h("td", { text: record.reason || "—" }),
      h("td", { className: "num", text: record.keptLine ? placeLabel(record.keptLine, record.keptSource) : "—" }),
    ]));
  }
  if (!pageRows.length) body.append(h("tr", {}, h("td", { colspan: "9", text: "No hay registros con estos filtros." })));
  table.append(body);
  $("#auditPageInfo").textContent = `${formatNumber(rows.length)} registros · página ${state.audit.page + 1} de ${pages}`;
  $("#auditPrev").disabled = state.audit.page === 0;
  $("#auditNext").disabled = state.audit.page >= pages - 1;
}

// ---------------------------------------------------------------------------
// Exportaciones
// ---------------------------------------------------------------------------
function exportRows(rows, fields, prefix) {
  if (!state.outcome) return;
  downloadText(toCsv(rows, fields), fileNameStamp(prefix));
}

// ---------------------------------------------------------------------------
// Historial
// ---------------------------------------------------------------------------
function buildHistoryEntry(kind, reason, parentId) {
  const outcome = state.outcome;
  const headers = outcome.headers || [];
  const mapping = {};
  if (outcome.mapping) for (const role of ROLES) mapping[ROLE_LABELS[role]] = outcome.mapping[role] === null ? "—" : headers[outcome.mapping[role]] || `Columna ${spreadsheetColumn(outcome.mapping[role])}`;
  else mapping["Detección"] = "Reglas originales (automática)";
  return {
    schema: HISTORY_SCHEMA,
    id: newId(),
    createdAt: new Date().toISOString(),
    kind,
    reason,
    parentId: parentId || null,
    file: { name: state.file.name, format: state.file.format, size: state.file.size, sha256: state.file.sha256, sheet: state.sheetName || null },
    mapping,
    counts: {
      processed: outcome.stats.processed,
      votes: outcome.stats.votes,
      validComments: outcome.stats.validComments,
      rejected: outcome.stats.rejected,
      invalid: outcome.stats.invalid,
      duplicates: outcome.stats.duplicates,
      limited: outcome.stats.limited,
      partial: outcome.stats.partial || 0,
      excludedVotes: outcome.stats.excludedVotes || 0,
      empty: outcome.stats.empty,
    },
    results: outcome.results.map(({ name, votes, pct, rank }) => ({ name, votes, pct, rank })),
    rules: outcome.rules,
    preset: presetOf(outcome.rules),
    rulesSummary: describeRules(outcome.rules),
    participantsText: state.prefs.participantsText,
    engineVersion: outcome.engineVersion,
    mode: state.mode,
  };
}

async function recordHistory(trigger, reasonText) {
  if (!state.prefs.history.enabled || !state.historyStore || !state.outcome || !state.file) return;
  let entry;
  if (trigger === "import") {
    const previous = state.file.previous;
    entry = buildHistoryEntry(previous ? "reprocesamiento" : "nuevo", previous ? `Mismo archivo que el conteo del ${formatDateTime(previous.createdAt)}` : "Archivo importado", previous?.id);
    state.importEntryId = entry.id;
  } else {
    entry = buildHistoryEntry("reprocesamiento", reasonText, state.importEntryId);
  }
  try {
    await addEntry(state.historyStore, entry);
    if (!state.importEntryId) state.importEntryId = entry.id;
    await refreshHistory();
  } catch {
    setStatus($("#globalStatus"), "warning", "No se pudo guardar el conteo en el historial.");
  }
}

const TRIGGER_REASONS = {
  rules: "Reglas de validación modificadas",
  participants: "Lista de participantes modificada",
  mapping: "Columnas modificadas",
  source: "Hoja, separador o encabezados modificados",
};
const scheduleReprocessHistory = debounce((trigger) => recordHistory("reprocess", TRIGGER_REASONS[trigger] || "Reprocesado"), 1500);

async function refreshHistory() {
  if (!state.historyStore) return;
  state.history = await state.historyStore.list();
  $("#navHistoryCount").textContent = state.history.length ? formatNumber(state.history.length) : "";
  renderHistory();
}

function renderHistory() {
  const table = clear($("#historyTable"));
  if (!state.history.length) {
    table.append(h("tbody", {}, h("tr", {}, h("td", { text: state.prefs.history.enabled ? "Todavía no hay conteos guardados." : "El historial está desactivado en Configuración." }))));
    $("#historyDetail").hidden = true;
    return;
  }
  table.append(h("thead", {}, h("tr", {}, ["Fecha", "Archivo", "Tipo", "Reglas", "Votos válidos", "Rechazados", "Primer puesto", ""].map((label, i) => h("th", { className: i === 4 || i === 5 ? "num" : "", text: label })))));
  const body = h("tbody");
  for (const entry of state.history) {
    const top = entry.results?.find((r) => r.rank === 1 && r.votes > 0);
    const tied = entry.results?.filter((r) => r.rank === 1 && r.votes > 0).length > 1;
    body.append(h("tr", { className: entry.id === state.selectedHistoryId ? "is-selected" : "" }, [
      h("td", { text: formatDateTime(entry.createdAt) }),
      h("td", { className: "clip" }, h("div", { text: entry.file?.name || "—" })),
      h("td", {}, h("span", { className: `pill ${entry.kind === "nuevo" ? "pill-green" : "pill-blue"}`, text: KIND_LABELS[entry.kind] || entry.kind })),
      h("td", { text: PRESET_LABELS[entry.preset] || entry.preset || "—" }),
      h("td", { className: "num", text: formatNumber(entry.counts?.votes) }),
      h("td", { className: "num", text: formatNumber(entry.counts?.rejected) }),
      h("td", { text: top ? `${top.name}${tied ? " (empate)" : ""}` : "—" }),
      h("td", {}, h("div", { className: "btn-row" }, [
        h("button", { type: "button", className: "btn btn-small", dataset: { historyView: entry.id }, text: "Ver" }),
        h("button", { type: "button", className: "btn btn-small btn-danger", dataset: { historyDelete: entry.id }, text: "Borrar" }),
      ])),
    ]));
  }
  table.append(body);
  renderHistoryDetail();
}

function renderHistoryDetail() {
  const detail = $("#historyDetail");
  const entry = state.history.find((e) => e.id === state.selectedHistoryId);
  if (!entry) { detail.hidden = true; return; }
  detail.hidden = false;
  clear(detail);
  const parent = entry.parentId ? state.history.find((e) => e.id === entry.parentId) : null;
  const kv = h("dl", { className: "kv" });
  const add = (label, value) => kv.append(h("dt", { text: label }), h("dd", { text: value }));
  add("Identificador", entry.id);
  add("Fecha y hora", formatDateTime(entry.createdAt));
  add("Tipo", `${KIND_LABELS[entry.kind] || entry.kind}${entry.reason ? ` · ${entry.reason}` : ""}`);
  if (entry.parentId) add("Conteo original", parent ? `${formatDateTime(parent.createdAt)} (${parent.id})` : entry.parentId);
  add("Archivo", `${entry.file?.name || "—"} · ${entry.file?.format || ""} · ${formatBytes(entry.file?.size || 0)}${entry.file?.sheet ? ` · hoja "${entry.file.sheet}"` : ""}`);
  if (entry.file?.sha256) add("Huella SHA-256", entry.file.sha256);
  add("Columnas", Object.entries(entry.mapping || {}).map(([k, v]) => `${k}: ${v}`).join(" · ") || "—");
  add("Registros procesados", formatNumber(entry.counts?.processed));
  add("Votos válidos", formatNumber(entry.counts?.votes));
  add("Comentarios válidos", `${formatNumber(entry.counts?.validComments)}${entry.counts?.partial ? ` (${formatNumber(entry.counts.partial)} parcialmente válidos)` : ""}`);
  if (entry.counts?.excludedVotes) add("Votos excluidos por límite", formatNumber(entry.counts.excludedVotes));
  add("Rechazados", `${formatNumber(entry.counts?.rejected)} (inválidos ${formatNumber(entry.counts?.invalid)}, duplicados ${formatNumber(entry.counts?.duplicates)}, exceden el límite ${formatNumber(entry.counts?.limited)})`);
  add("Reglas", (entry.rulesSummary || []).join(" · "));
  add("Modo", entry.mode === "production" ? "Producción" : "Local");
  const results = h("table", { className: "data" }, [
    h("thead", {}, h("tr", {}, [h("th", { className: "num", text: "Posición" }), h("th", { text: "Participante" }), h("th", { className: "num", text: "Votos" }), h("th", { className: "num", text: "%" })])),
    h("tbody", {}, (entry.results || []).map((r) => h("tr", {}, [h("td", { className: "num", text: r.rank }), h("td", { text: r.name }), h("td", { className: "num", text: formatNumber(r.votes) }), h("td", { className: "num", text: formatPct(r.pct) })]))),
  ]);
  detail.append(h("h3", { text: "Detalle del conteo" }), kv, h("h3", { text: "Resultados" }), h("div", { className: "table-wrap" }, results), h("h3", { text: "Participantes usados" }), h("pre", { className: "mono", text: entry.participantsText || "—" }));
}

async function deleteHistoryEntry(id) {
  const entry = state.history.find((e) => e.id === id);
  if (!entry) return;
  const ok = await confirmDialog({ title: "¿Borrar este conteo del historial?", text: `${formatDateTime(entry.createdAt)} · ${entry.file?.name || ""}. Esta acción no se puede deshacer.`, confirmLabel: "Borrar" });
  if (!ok) return;
  await state.historyStore.delete(id);
  if (state.selectedHistoryId === id) state.selectedHistoryId = null;
  await refreshHistory();
}

async function clearHistory() {
  if (!state.history.length) return;
  const ok = await confirmDialog({ title: "¿Borrar todo el historial?", text: `Se eliminarán ${state.history.length} conteos guardados en este navegador. Podés exportarlos antes como JSON. Esta acción no se puede deshacer.`, confirmLabel: "Borrar todo" });
  if (!ok) return;
  await state.historyStore.clear();
  state.selectedHistoryId = null;
  await refreshHistory();
}

function exportHistory() {
  const payload = { app: "ghny-tiktok-counter", schema: HISTORY_SCHEMA, exportedAt: new Date().toISOString(), entries: state.history };
  downloadText(JSON.stringify(payload, null, 2), fileNameStamp("historial-conteo-tiktok", "json"), "application/json");
}

async function importHistory(file) {
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error("El archivo de historial es demasiado grande.");
    const data = JSON.parse(await file.text());
    if (data?.app !== "ghny-tiktok-counter" || !Array.isArray(data.entries)) throw new Error("El archivo no es un historial exportado por este contador.");
    const existing = new Set(state.history.map((e) => e.id));
    const entries = data.entries.map(sanitizeImportedEntry).filter((e) => e && !existing.has(e.id));
    for (const entry of entries) await state.historyStore.put(entry);
    await refreshHistory();
    setStatus($("#globalStatus"), "success", `Historial importado: ${entries.length} conteos nuevos (${data.entries.length - entries.length} ya existían o eran inválidos).`);
  } catch (error) {
    setStatus($("#globalStatus"), "error", `No se pudo importar el historial: ${error.message}`);
  } finally {
    $("#historyImportInput").value = "";
  }
}

// ---------------------------------------------------------------------------
// Configuración
// ---------------------------------------------------------------------------
function settingValue(def) {
  if (def.scope === "fixed") return true;
  return state.prefs[def.scope][def.key];
}

function renderSettings() {
  const rules = state.prefs.rules;
  const original = rules.engine === "original";
  for (const [containerId, defs] of Object.entries(SETTINGS)) {
    const container = clear($(`#${containerId}`));
    for (const def of defs) {
      let disabled = def.locked || (def.recommendedOnly && original);
      if (def.dependsOn && (def.dependsValue !== undefined ? state.prefs[def.scope][def.dependsOn] !== def.dependsValue : !state.prefs[def.scope][def.dependsOn])) disabled = true;
      const notes = [];
      if (def.recommendedOnly && original) notes.push("No aplica con Reglas originales.");
      const isUserLimit = def.key === "limitPerUser" || def.key === "limitTotalPerUser";
      if (isUserLimit && state.outcome?.userKind === "none" && !original) notes.push("No aplicable con el archivo actual: no tiene columna de usuario.");
      if (isUserLimit && state.outcome?.userKind === "display" && !original) notes.push("El archivo actual solo tiene nombre visible: el límite no está garantizado.");
      if (def.key === "autoProcess" && !state.prefs.import.autoDetectColumns) notes.push("Con la detección automática apagada, el conteo arranca al confirmar las columnas.");
      let control;
      const id = `setting-${def.scope}-${def.key}`;
      if (def.type === "select") {
        control = h("select", { id, className: "inline-select", disabled, "aria-describedby": `${id}-desc` }, def.options.map(([value, label]) => h("option", { value, text: label, selected: rules[def.key] === value })));
        control.addEventListener("change", () => updateRules({ [def.key]: control.value }));
      } else if (def.type === "code") {
        control = h("input", { type: "text", className: "inline-input", id, inputmode: "numeric", value: rules.voteCode, disabled, "aria-describedby": `${id}-desc`, maxlength: "12" });
        control.addEventListener("change", () => {
          if (!isValidVoteCode(control.value)) { setStatus($("#globalStatus"), "error", "El código de voto debe tener entre 2 y 12 dígitos."); control.value = rules.voteCode; return; }
          updateRules({ voteCode: control.value.trim() });
        });
      } else if (def.type === "number") {
        const min = def.min ?? 1;
        const max = def.max ?? MAX_PER_USER_LIMIT;
        control = h("input", { type: "number", className: "inline-input", id, min: String(min), max: String(max), step: "1", value: String(rules[def.key]), disabled, "aria-describedby": `${id}-desc` });
        control.addEventListener("change", () => {
          const value = Number.parseInt(control.value, 10);
          if (!Number.isFinite(value) || value < min || value > max) {
            setStatus($("#globalStatus"), "warning", `"${def.label}" debe ser un número entre ${min} y ${max}. Se ajustó a un valor permitido.`);
          }
          updateRules({ [def.key]: control.value });
        });
      } else {
        const input = h("input", { type: "checkbox", role: "switch", id, checked: Boolean(settingValue(def)), disabled, "aria-describedby": `${id}-desc` });
        input.addEventListener("change", () => onToggle(def, input.checked));
        control = h("span", { className: "switch" }, [input, h("span", { className: "track", "aria-hidden": "true" })]);
      }
      const [tagLabel, tagTone] = TAG_LABELS[def.tag];
      container.append(h("div", { className: "setting", "aria-disabled": disabled ? "true" : null }, [
        h("div", {}, [
          h("label", { className: "setting-label", for: id, text: def.label }),
          h("div", { className: "setting-desc", id: `${id}-desc`, text: [def.desc, ...notes].join(" ") }),
          h("div", { className: "setting-tags" }, [h("span", { className: `pill ${tagTone}`, text: tagLabel }), def.locked ? h("span", { className: "pill", text: "Siempre activo" }) : null]),
        ]),
        control,
      ]));
    }
    if (containerId === "settingsHistory") {
      container.append(h("div", { className: "setting" }, [
        h("div", {}, [h("span", { className: "setting-label", text: "Reiniciar el conteo actual" }), h("div", { className: "setting-desc", text: "Pide confirmación. Borra el archivo, los resultados y la auditoría actuales; no borra el historial ni la configuración." })]),
        h("button", { type: "button", className: "btn btn-small btn-danger", disabled: !state.source, onclick: resetCount, text: "Reiniciar…" }),
      ]));
    }
  }
}

function onToggle(def, value) {
  if (def.scope === "rules") { updateRules({ [def.key]: value }); return; }
  state.prefs[def.scope][def.key] = value;
  savePreferences();
  if (def.scope === "display") {
    applyDisplayClasses();
    if (def.key === "compareOriginal" && state.source && state.firstCountDone) runCountNow("display");
    else renderResults();
  } else if (def.scope === "import") {
    renderPreview();
    renderSettings();
  } else if (def.scope === "history") {
    renderResults();
    renderHistory();
  }
}

function updateRules(patch) {
  const next = sanitizeRules({ ...state.prefs.rules, ...patch });
  const changed = JSON.stringify(next) !== JSON.stringify(state.prefs.rules);
  state.prefs.rules = next;
  savePreferences();
  updatePresetUI();
  renderSettings();
  renderParticipantWarnings();
  if (changed && state.source) {
    if (patch.voteCode || patch.engine !== undefined) {
      // El código de voto cambia la detección de columnas por contenido.
      engine.call("describe", { headerRow: state.headerRow, voteCode: next.voteCode }).then((info) => { state.source = info; recount("rules"); }).catch(() => recount("rules"));
    } else {
      recount("rules");
    }
  }
}

function choosePreset(preset) {
  if (preset === "recommended") updateRules({ ...RECOMMENDED_RULES, engine: "recommended" });
  else if (preset === "original") updateRules({ ...ORIGINAL_RULES, namesBeforeCodeOnly: state.prefs.rules.namesBeforeCodeOnly });
}

async function restoreDefaults() {
  const ok = await confirmDialog({ title: "¿Restablecer la configuración?", text: "Se vuelven a los valores predeterminados todas las opciones (reglas, importación, visualización e historial). La lista de participantes y el historial no se modifican.", confirmLabel: "Restablecer" });
  if (!ok) return;
  const engineBefore = state.prefs.rules.engine;
  state.prefs = resetPrefs(state.prefs.participantsText);
  applyDisplayClasses();
  updatePresetUI();
  renderSettings();
  renderParticipantWarnings();
  renderPreview();
  if (state.source && engineBefore !== undefined) recount("rules");
  renderHistory();
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------
function bindEvents() {
  for (const button of $$("[data-nav]")) button.addEventListener("click", () => showSection(button.dataset.nav));
  document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-goto]");
    if (link) { event.preventDefault(); showSection(link.dataset.goto); }
  });
  $("#participants").addEventListener("input", onParticipantsChanged);
  $("#fileInput").addEventListener("change", (event) => handleFiles(event.target.files));
  $("#appendInput").addEventListener("change", (event) => handleFiles(event.target.files, { append: true }));
  const dropzone = $("#dropzone");
  ["dragenter", "dragover"].forEach((type) => dropzone.addEventListener(type, () => dropzone.classList.add("is-over")));
  ["dragleave", "drop"].forEach((type) => dropzone.addEventListener(type, () => dropzone.classList.remove("is-over")));
  $("#countBtn").addEventListener("click", () => runCountNow("import"));
  $("#confirmMappingBtn").addEventListener("click", confirmMapping);
  $("#autoMappingBtn").addEventListener("click", backToAutoMapping);
  $("#editMappingBtn").addEventListener("click", () => { showMapping(currentMapping()); $("#mappingCard").scrollIntoView({ behavior: animationsOn() ? "smooth" : "auto", block: "start" }); });
  $("#resetBtn").addEventListener("click", resetCount);

  for (const button of $$("#auditTabs [role=tab]")) button.addEventListener("click", () => { state.audit.tab = button.dataset.tab; state.audit.page = 0; renderAudit(); });
  $("#auditSearch").addEventListener("input", debounce((event) => { state.audit.search = event.target.value; state.audit.page = 0; renderAudit(); }, 200));
  $("#auditReason").addEventListener("change", (event) => { state.audit.reason = event.target.value; state.audit.page = 0; renderAudit(); });
  $("#auditParticipant").addEventListener("change", (event) => { state.audit.participant = event.target.value; state.audit.page = 0; renderAudit(); });
  $("#auditPrev").addEventListener("click", () => { state.audit.page = Math.max(0, state.audit.page - 1); renderAudit(); });
  $("#auditNext").addEventListener("click", () => { state.audit.page += 1; renderAudit(); });

  $("#exportResultsBtn").addEventListener("click", () => exportRows(state.outcome.results.map((r) => ({ ...r, pctText: formatPct(r.pct) })), RESULTS_EXPORT_FIELDS, "resultados-tiktok"));
  $("#exportAuditBtn").addEventListener("click", () => {
    const rows = filteredRecords();
    if (!isMerged()) { exportRows(rows, AUDIT_EXPORT_FIELDS, `auditoria-${state.audit.tab}`); return; }
    const named = rows.map((r) => ({ ...r, sourceName: state.file.sources[r.source]?.name || "" }));
    exportRows(named, [["sourceName", "Archivo"], ...AUDIT_EXPORT_FIELDS], `auditoria-${state.audit.tab}`);
  });
  $("#exportValidBtn").addEventListener("click", () => exportRows(state.outcome.records.filter((r) => r.status === "valid"), VALID_EXPORT_FIELDS, "votos-validados"));
  $("#exportInvalidBtn").addEventListener("click", () => exportRows(state.outcome.records.filter((r) => r.status === "rejected" && r.reasonCode !== "EMPTY_ROW"), INVALID_EXPORT_FIELDS, "votos-no-validados"));
  $("#exportMultipleBtn").addEventListener("click", () => exportRows(state.outcome.multiple, MULTIPLE_EXPORT_FIELDS, "usuarios-multiples"));

  $("#historyTable").addEventListener("click", (event) => {
    const view = event.target.closest("[data-history-view]");
    const del = event.target.closest("[data-history-delete]");
    if (view) { state.selectedHistoryId = view.dataset.historyView; renderHistory(); $("#historyDetail").scrollIntoView({ behavior: animationsOn() ? "smooth" : "auto" }); }
    if (del) deleteHistoryEntry(del.dataset.historyDelete);
  });
  $("#historyExportBtn").addEventListener("click", exportHistory);
  $("#historyImportInput").addEventListener("change", (event) => importHistory(event.target.files?.[0]));
  $("#historyClearBtn").addEventListener("click", clearHistory);

  for (const input of $$('input[name="preset"]')) input.addEventListener("change", () => input.checked && choosePreset(input.value));
  $("#restoreDefaultsBtn").addEventListener("click", restoreDefaults);
  window.matchMedia?.("(prefers-reduced-motion: reduce)").addEventListener?.("change", () => renderResults());
}
