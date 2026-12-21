// Textos de la interfaz para motivos, estados y configuración.

export const REASON_LABELS = Object.freeze({
  VALID: "Válido",
  PARTIAL: "Parcialmente válido",
  DUP_USER_TEXT: "Comentario repetido del mismo usuario",
  EMPTY_ROW: "Fila vacía",
  MISSING_COMMENT: "Comentario vacío",
  UNPARSEABLE: "Celda con error",
  NO_CODE: "Sin código de voto",
  NO_PARTICIPANT: "Sin participante reconocido",
  DUP_ROW: "Fila idéntica",
  DUP_ID: "ID de comentario repetido",
  DUP_MERGED: "Ya incluido desde otra exportación",
  MISSING_USER: "Sin usuario",
  USER_LIMIT: "Excede el límite por participante",
  USER_TOTAL_LIMIT: "Excede el máximo total por usuario",
  LEGACY_DUP_ID: "Comment ID duplicado (original)",
  LEGACY_NO_CODE: "Sin 9009 (original)",
  LEGACY_NO_PARTICIPANT: "Sin candidato (original)",
  LEGACY_REPEAT: "Voto repetido (original)",
  LEGACY_REPLACED: "Reemplazado por otro comentario (original)",
  LEGACY_TIE: "Desempate (original)",
});

export const CATEGORY_TONES = Object.freeze({ valid: "pill-green", partial: "pill-accent", invalid: "pill-red", duplicate: "pill-orange", limit: "pill-blue" });

export const SECTION_TITLES = Object.freeze({
  import: "Importar",
  results: "Resultados",
  audit: "Auditoría de votos",
  history: "Historial de conteos",
  settings: "Configuración",
});

export const ROLE_HELP = Object.freeze({
  comment: "Texto del comentario con el voto (obligatorio).",
  user: "Usuario único de TikTok (@usuario o Unique ID). Es lo más confiable para el límite por usuario.",
  displayName: "Nombre visible. Si no hay usuario único, se usa para el límite, sin garantía.",
  commentId: "Identificador del comentario. Sirve para detectar duplicados.",
  date: "Fecha del comentario. Solo informativa (no cambia qué voto se conserva).",
});

export const KIND_LABELS = Object.freeze({ nuevo: "Conteo nuevo", reprocesamiento: "Reprocesamiento" });

/** Definición del panel de configuración. scope: dónde vive el valor en las preferencias. */
export const SETTINGS = Object.freeze({
  settingsImport: [
    { scope: "import", key: "autoProcess", label: "Procesamiento automático", desc: "Contar apenas se importa un archivo cuyas columnas se identifican sin dudas. Si está apagado, aparece el botón \"Contabilizar votos\".", tag: "flow" },
    { scope: "import", key: "autoDetectColumns", label: "Detección automática de columnas", desc: "Si está apagado, siempre se pide confirmar las columnas antes de contar.", tag: "flow" },
    { scope: "import", key: "showPreview", label: "Mostrar vista previa", desc: "Formato, columnas identificadas, primeros registros y advertencias.", tag: "visual" },
  ],
  settingsValidation: [
    { scope: "rules", key: "voteCode", type: "code", label: "Código de voto", desc: "Número que debe aparecer en el comentario (se aceptan espacios entre dígitos: 9 0 0 9). No se acepta dentro de otros números.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "namesBeforeCodeOnly", label: "Contar nombres solo antes del código", desc: "Ignora nombres escritos después del código de voto.", tag: "count" },
    { scope: "fixed", key: "excludeUnreadable", label: "Excluir registros inválidos", desc: "Siempre activo: filas vacías, comentarios vacíos, celdas con error, sin código o sin participante se excluyen del conteo y quedan en la auditoría con su motivo.", tag: "count", locked: true },
    { scope: "rules", key: "detectDuplicates", label: "Detectar duplicados", desc: "Excluye filas idénticas y comentarios con un ID ya visto (si se apaga, cuentan como votos separados). Un comentario repetido por el mismo usuario que no suma votos nuevos se marca como duplicado.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "limitPerUser", label: "Limitar votos por usuario y participante", desc: "Cada usuario puede votar a diferentes participantes, pero solo se contabilizan hasta N votos por cada participante. Los votos repetidos que excedan el límite se excluyen.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "maxPerUser", type: "number", label: "Máximo de votos por participante y usuario", desc: "Por defecto 1. Se conservan los primeros votos (los más antiguos por fecha, o según el orden elegido abajo); un comentario que nombra a varios participantes suma solo a los que todavía no alcanzaron el límite.", tag: "count", recommendedOnly: true, dependsOn: "limitPerUser" },
    { scope: "rules", key: "limitTotalPerUser", label: "Limitar votos totales por usuario", desc: "Además del límite por participante, cada usuario suma como máximo M votos contabilizables en todo el conteo, sumando todos los participantes. Se conservan los primeros (los más antiguos por fecha, o según el orden elegido abajo); los que superan el máximo se excluyen.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "maxTotalPerUser", type: "number", min: 1, max: 50, label: "Máximo de votos contabilizables por usuario", desc: "Entre 1 y 50. Por defecto 10. En un comentario con varios participantes, cuentan los primeros mencionados hasta llegar al máximo.", tag: "count", recommendedOnly: true, dependsOn: "limitTotalPerUser" },
    { scope: "rules", key: "countOrder", type: "select", options: [["date", "Por fecha (más antiguos primero)"], ["file", "Por orden del archivo"]], label: "Orden para decidir qué votos cuentan", desc: "Cuando un usuario supera un límite o hay comentarios duplicados, cuentan los comentarios hechos antes. Si el archivo no tiene columna de fecha, se usa el orden del archivo; las filas sin fecha legible van al final.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "ambiguousDates", type: "select", options: [["dmy", "Día/mes (03/11 = 3 de noviembre)"], ["mdy", "Mes/día (03/11 = 11 de marzo)"]], label: "Fechas ambiguas", desc: "Solo se usa cuando ninguna fecha del archivo permite saber si el primer número es el día o el mes.", tag: "count", recommendedOnly: true, dependsOn: "countOrder", dependsValue: "date" },
    { scope: "rules", key: "acceptMissingUser", label: "Aceptar votos sin usuario", desc: "Si una fila no tiene usuario identificable, contarla igual (sin límite). Apagado: se rechaza como \"Sin usuario\".", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "ignoreCase", label: "Ignorar mayúsculas y minúsculas", desc: "HUGO = hugo.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "ignoreAccents", label: "Ignorar tildes", desc: "Tomás = tomas, ñ = n.", tag: "count", recommendedOnly: true },
    { scope: "rules", key: "zeroAsO", label: "Leer el 0 como o", desc: "r0ma = roma (no afecta al código de voto).", tag: "count", recommendedOnly: true },
  ],
  settingsDisplay: [
    { scope: "display", key: "showPercentages", label: "Mostrar porcentajes", desc: "Calculados solo sobre votos válidos. Los empatados muestran el mismo porcentaje; si por eso no suman 100,0 %, se aclara debajo del ranking.", tag: "visual" },
    { scope: "display", key: "sortByVotes", label: "Ordenar por cantidad de votos", desc: "Empates: se mantiene el orden de la lista de participantes. Apagado: orden de la lista.", tag: "visual" },
    { scope: "display", key: "showBars", label: "Mostrar barras de progreso", desc: "Proporcionales al porcentaje de votos válidos.", tag: "visual" },
    { scope: "display", key: "animations", label: "Activar animaciones", desc: "Se desactivan solas si el sistema pide reducir el movimiento.", tag: "visual" },
    { scope: "display", key: "compareOriginal", label: "Comparar con reglas originales", desc: "Muestra, junto a cada participante, cuántos votos daría el algoritmo anterior con el mismo archivo.", tag: "visual" },
  ],
  settingsHistory: [
    { scope: "history", key: "enabled", label: "Guardar historial de conteos", desc: "Guarda en este navegador resultados, totales y reglas de cada conteo (sin usuarios ni comentarios). Apagarlo no borra el historial existente.", tag: "storage" },
    { scope: "history", key: "showValidRejected", label: "Mostrar votos válidos y rechazados", desc: "Tarjetas de comentarios válidos y rechazados en Resultados.", tag: "visual" },
  ],
});

export const TAG_LABELS = Object.freeze({
  count: ["Afecta el conteo", "pill-accent"],
  visual: ["Solo visual", "pill-blue"],
  flow: ["Flujo de importación", ""],
  storage: ["Almacenamiento local", ""],
});
