// Reconocimiento de votos del motor recomendado.
// - El código de voto (por defecto 9009) puede tener espacios entre dígitos
//   ("9 0 0 9") pero NO se acepta dentro de otros números ("19009", "990099").
// - Los participantes se reconocen solo como palabras completas a partir de
//   las variantes configuradas (sin coincidencias parciales: "aroma" no es "Roma").
// - Un comentario puede mencionar a varios participantes: se devuelven todos,
//   en el orden en que aparecen.
import { normalizeText, zeroToO, escapeRegExp } from "./normalize.js";

export function buildCodeRegex(voteCode) {
  const digits = String(voteCode).split("").map(escapeRegExp).join("\\s*");
  return new RegExp(`(?<!\\d)${digits}(?!\\d)`, "gu");
}

export function compileMatcher(parsedParticipants, rules) {
  const codeRegex = buildCodeRegex(rules.voteCode);
  const ownerByKey = new Map(parsedParticipants.entries.map((entry) => [entry.key, entry]));
  const keys = [...ownerByKey.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const flags = "gu";
  // Límite de palabra: no puede haber una letra pegada antes ni después.
  // Se permiten dígitos pegados ("hugo9009") porque el código se enmascara antes.
  const nameRegex = keys.length
    ? new RegExp(`(?<!\\p{L})(?:${keys.map((key) => escapeRegExp(key).replace(/ /g, "\\s+")).join("|")})(?!\\p{L})`, flags)
    : null;

  function detect(comment) {
    const base = normalizeText(comment, rules);
    codeRegex.lastIndex = 0;
    const codeMatches = [...base.matchAll(codeRegex)];
    if (!codeMatches.length) return { hasCode: false, votes: [], matches: [], codeCount: 0 };
    let names = rules.zeroAsO ? zeroToO(base) : base;
    // Enmascarar el código para que no interfiera con los nombres (mismo largo → mismas posiciones).
    let masked = "";
    let cursor = 0;
    for (const match of codeMatches) {
      masked += names.slice(cursor, match.index) + " ".repeat(match[0].length);
      cursor = match.index + match[0].length;
    }
    names = masked + names.slice(cursor);
    if (rules.namesBeforeCodeOnly) names = names.slice(0, codeMatches[codeMatches.length - 1].index);
    const votes = [];
    const matches = [];
    if (nameRegex) {
      nameRegex.lastIndex = 0;
      for (const match of names.matchAll(nameRegex)) {
        const entry = ownerByKey.get(match[0].replace(/\s+/g, " "));
        if (!entry) continue;
        matches.push({ text: base.slice(match.index, match.index + match[0].length), variant: entry.source, participant: entry.participant });
        if (!votes.includes(entry.participant)) votes.push(entry.participant);
      }
    }
    return { hasCode: true, votes, matches, codeCount: codeMatches.length };
  }

  return { detect, codeRegex };
}
