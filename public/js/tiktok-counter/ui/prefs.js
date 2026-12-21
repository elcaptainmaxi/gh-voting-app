// Preferencias persistentes (localStorage). Solo configuración: nunca datos importados.
import { RECOMMENDED_RULES, sanitizeRules } from "../core/rules.js";

const KEY = "ghny.tiktokCounter.prefs.v1";

export const DEFAULT_PARTICIPANTS = "Hugo: hugo, hugoo, hugooo, huego\nTomás: tomas, tomás, tomaz, tomass\nRoma: roma, romaa, romma\nXeli: xeli, xelii, xely, xelly, xelli, xexi";

export const DEFAULT_PREFS = Object.freeze({
  version: 1,
  rules: { ...RECOMMENDED_RULES },
  import: { autoProcess: true, autoDetectColumns: true, showPreview: true },
  display: { showPercentages: true, sortByVotes: true, showBars: true, animations: true, compareOriginal: false },
  history: { enabled: true, showValidRejected: true },
  participantsText: DEFAULT_PARTICIPANTS,
});

function merge(defaults, saved) {
  const out = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (value && typeof value === "object" && !Array.isArray(value)) out[key] = merge(value, saved?.[key] ?? {});
    else if (saved && typeof saved[key] === typeof value) out[key] = saved[key];
    else out[key] = value;
  }
  return out;
}

export function loadPrefs() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { saved = null; }
  const prefs = merge(DEFAULT_PREFS, saved || {});
  prefs.rules = sanitizeRules(prefs.rules);
  if (typeof prefs.participantsText !== "string" || !prefs.participantsText.trim()) prefs.participantsText = DEFAULT_PARTICIPANTS;
  return prefs;
}

export function savePrefs(prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export function resetPrefs(currentParticipants) {
  const prefs = merge(DEFAULT_PREFS, {});
  prefs.participantsText = currentParticipants || DEFAULT_PARTICIPANTS;
  savePrefs(prefs);
  return prefs;
}
