// Lectura de fechas de comentarios para ordenar los votos cronológicamente.
// Devuelve un número comparable (milisegundos). Las fechas sin zona horaria se
// toman como hora "de reloj" (sin convertir), lo que alcanza para ordenarlas
// entre sí dentro del mismo archivo.
//
// Formatos admitidos:
//  - Unix en segundos (10 dígitos) o milisegundos (13 dígitos), como create_time de TikTok.
//  - ISO: 2026-11-03, 2026-11-03 21:15, 2026-11-03T21:15:02Z, con o sin zona (+03:00).
//  - AAAA/MM/DD con hora opcional.
//  - DD/MM/AAAA o MM/DD/AAAA (también con - o .), año de 2 o 4 dígitos, hora opcional
//    y AM/PM opcional. El orden día/mes se decide por columna (ver detectDayFirst).
//  - Textos en inglés con nombre de mes ("Nov 3, 2026 9:15 PM").

const UNIX = /^\d{10}(\d{3})?$/;
const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
const YMD = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])\.?\s?m\.?)?)?$/i;
const MONTH_NAME = /[a-z]{3}/i;

function build(y, mo, d, h = 0, mi = 0, s = 0, ms = 0) {
  const year = y < 100 ? 2000 + y : y;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const value = Date.UTC(year, mo - 1, d, h, mi, s, ms);
  const check = new Date(value);
  if (check.getUTCDate() !== d || check.getUTCMonth() !== mo - 1) return null; // 31/02, etc.
  return value;
}

function hour12(h, ampm) {
  if (!ampm) return h;
  const pm = ampm.toLowerCase() === "p";
  if (h < 1 || h > 12) return NaN;
  return pm ? (h % 12) + 12 : h % 12;
}

/**
 * Decide si las fechas con barras de una columna son día/mes (true) o mes/día (false).
 * Si algún valor tiene el primer número > 12 → día/mes; si el segundo > 12 → mes/día.
 * Si no hay forma de saberlo, usa la preferencia (fallback) y lo informa.
 */
export function detectDayFirst(values, fallback = "dmy") {
  let dayFirstEvidence = 0;
  let monthFirstEvidence = 0;
  let slashDates = 0;
  for (const raw of values) {
    const m = DMY.exec(unwrapExcelText(raw));
    if (!m) continue;
    slashDates += 1;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) dayFirstEvidence += 1;
    else if (b > 12 && a <= 12) monthFirstEvidence += 1;
  }
  if (dayFirstEvidence && !monthFirstEvidence) return { dayFirst: true, ambiguous: false, slashDates };
  if (monthFirstEvidence && !dayFirstEvidence) return { dayFirst: false, ambiguous: false, slashDates };
  return { dayFirst: fallback !== "mdy", ambiguous: slashDates > 0, conflicting: Boolean(dayFirstEvidence && monthFirstEvidence), slashDates };
}

/** Convierte un texto de fecha en un número comparable, o null si no se puede interpretar. */
/** Quita el envoltorio de texto de Excel ="…" que usan algunas exportaciones (por ejemplo ExportTok). */
export function unwrapExcelText(value) {
  const text = String(value ?? "").trim();
  const m = /^="(.*)"$/s.exec(text);
  return m ? m[1].replace(/""/g, '"').trim() : text;
}

export function parseCommentDate(raw, { dayFirst = true } = {}) {
  const text = unwrapExcelText(raw);
  if (!text) return null;
  if (UNIX.test(text)) return text.length === 13 ? Number(text) : Number(text) * 1000;
  let m = ISO.exec(text);
  if (m) {
    const base = build(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), m[7] ? Math.round(Number(`0.${m[7]}`) * 1000) : 0);
    if (base === null) return null;
    if (!m[8] || m[8].toUpperCase() === "Z") return base;
    const sign = m[8][0] === "-" ? -1 : 1;
    const digits = m[8].replace(/[^\d]/g, "");
    const offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60000;
    return base - offset;
  }
  m = YMD.exec(text);
  if (m) return build(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = DMY.exec(text);
  if (m) {
    const [day, month] = dayFirst ? [+m[1], +m[2]] : [+m[2], +m[1]];
    const h = hour12(+(m[4] || 0), m[7]);
    if (Number.isNaN(h)) return null;
    return build(+m[3], month, day, h, +(m[5] || 0), +(m[6] || 0));
  }
  if (MONTH_NAME.test(text)) {
    const value = Date.parse(text);
    if (Number.isFinite(value)) return value - new Date(value).getTimezoneOffset() * 60000;
  }
  return null;
}
