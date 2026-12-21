// Normalización de texto para COMPARAR votos. Nunca se usa para modificar los
// datos originales: el registro original se conserva tal cual en la auditoría.

// Caracteres invisibles frecuentes en comentarios de redes sociales:
// zero-width space/joiner, word joiner, BOM, guion suave y selectores de variación.
const INVISIBLE = /[​-‍⁠﻿­︀-️]/g;
const COMBINING_MARKS = /\p{M}/gu;
const WHITESPACE = /\s+/g;

/**
 * Normaliza un texto según las reglas de comparación.
 * - NFKC: unifica variantes Unicode (letras "decorativas" 𝐇𝐮𝐠𝐨, dígitos de ancho completo, ligaduras).
 * - ignoreCase: compara sin distinguir mayúsculas.
 * - ignoreAccents: compara sin tildes ni diacríticos (á→a, ü→u, ñ→n, ı→i).
 * - Siempre elimina caracteres invisibles y colapsa espacios.
 * El resultado conserva un carácter por cada carácter "visible" del texto normalizado,
 * de modo que reemplazos 1:1 posteriores (como 0→o) mantienen las posiciones.
 */
const PLAIN_ASCII = /^[\x20-\x7e]*$/;

export function normalizeText(value, { ignoreCase = true, ignoreAccents = true } = {}) {
  const input = String(value ?? "");
  // Camino rápido: el texto ASCII imprimible no cambia con NFKC ni con la quita de tildes.
  if (PLAIN_ASCII.test(input)) {
    const lowered = ignoreCase ? input.toLowerCase() : input;
    return lowered.replace(WHITESPACE, " ").trim();
  }
  let text = input.normalize("NFKC").replace(INVISIBLE, "");
  if (ignoreCase) text = text.toLowerCase();
  if (ignoreAccents) text = text.normalize("NFD").replace(COMBINING_MARKS, "").replace(/ı/g, "i").normalize("NFC");
  return text.replace(WHITESPACE, " ").trim();
}

/** Reemplazo 1:1 de dígito cero por la letra o (r0ma → roma). */
export function zeroToO(text) {
  return text.replace(/0/g, "o");
}

/**
 * Clave para identificar a un usuario de TikTok: sin espacios sobrantes,
 * sin "@" inicial, sin distinguir mayúsculas y con Unicode normalizado.
 */
export function normalizeUserKey(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();
}

/** Normalización de encabezados de columnas (para detectar columnas por nombre). */
export function normalizeHeader(value) {
  return normalizeText(value, { ignoreCase: true, ignoreAccents: true })
    .replace(/[_\-.:/()[\]#]+/g, " ")
    .replace(WHITESPACE, " ")
    .trim();
}

/** Normalización para búsquedas en la interfaz (auditoría, historial). */
export function normalizeSearch(value) {
  return normalizeText(value, { ignoreCase: true, ignoreAccents: true });
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
