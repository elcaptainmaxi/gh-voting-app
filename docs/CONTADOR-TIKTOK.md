# Contador de votos de TikTok

Herramienta de producción para contar votos «nombre al 9009» a partir de comentarios exportados de TikTok (CSV o Excel). Todo el procesamiento ocurre **en el navegador**: los archivos no se envían a ningún servidor.

Tiene dos modos, con la misma lógica de conteo:

| | Modo local | Modo producción |
|---|---|---|
| Dónde | Tu PC, `http://localhost:3100/conteo-tiktok.html` | Railway, `/conteo-tiktok` |
| Acceso | Sin login (solo desde esta PC) | Solo administradores logueados con Discord |
| Requiere | Node.js | El servidor actual |
| Base de datos | No | No (el contador no la usa) |

---

## Uso en Windows (modo local)

### 1. Requisitos (una sola vez)
1. Instalá **Node.js LTS** (versión 18 o más nueva) desde <https://nodejs.org>.
2. Comprobá la instalación: abrí **PowerShell** y ejecutá `node -v`.

### 2. Habilitar Excel (una sola vez, opcional)
Sin este paso el contador funciona con CSV. Para leer `.xlsx` y `.xls`:

```powershell
cd D:\gh-voting-app-main\gh-voting-app-main
npm run contador:sheetjs
```

Esto descarga **SheetJS Community Edition 0.20.3** desde su fuente oficial (`cdn.sheetjs.com`) y la verifica antes de guardarla en `public/vendor/sheetjs/`:
- solo HTTPS, sin redirecciones;
- el paquete oficial declara `xlsx@0.20.3`;
- el script descargado es idéntico byte a byte al incluido en el paquete oficial;
- registra el hash SHA-256 en `SHA256SUMS` (las próximas instalaciones deben coincidir).

No uses el paquete `xlsx` del registro npm: quedó en la versión 0.18.5, que tiene vulnerabilidades conocidas.

### 3. Iniciar el contador
Opción A, con doble clic: **`Iniciar-contador.cmd`** (en la carpeta del proyecto).

Opción B, desde PowerShell:

```powershell
cd D:\gh-voting-app-main\gh-voting-app-main
npm run contador
```

Se abre el navegador en **http://localhost:3100/conteo-tiktok.html**. Si no se abre, copiá esa dirección. Para detener el servidor: **Ctrl + C** en la ventana.

No hace falta `npm install`, ni PostgreSQL, ni credenciales de Discord.

### 4. Contar
1. **Importar:** revisá la lista de participantes y elegí o arrastrá el archivo.
2. El conteo arranca solo. Si hay dudas con las columnas, el contador te pide confirmarlas.
3. **Resultados:** ranking, votos válidos, porcentajes y totales.
4. **Auditoría:** cada registro con su estado y su motivo; con búsqueda, filtros y descargas CSV.
5. **Historial:** conteos anteriores (se guardan en el navegador).

### Problemas frecuentes
| Mensaje | Qué hacer |
|---|---|
| `El puerto 3100 ya está en uso` | Cerrá la otra ventana del contador o cambiá `TIKTOK_COUNTER_PORT` en `contador-local.ini`. |
| `Modo local desactivado` | En `contador-local.ini` tiene que decir `TIKTOK_COUNTER_LOCAL_MODE=true`. |
| `falta la librería oficial SheetJS` | Ejecutá `npm run contador:sheetjs` (o exportá el archivo como CSV). |
| Tildes raras (`TomÃ¡s`, `Tom�s`) | Exportá desde Excel como **CSV UTF-8**. El contador también detecta CSV "ANSI" (Windows-1252) y lo avisa. |
| `node` no se reconoce | Reinstalá Node.js LTS y abrí una ventana nueva de PowerShell. |

> El historial y las preferencias se guardan **por dirección**: `localhost:3100` y el sitio de Railway tienen historiales separados. Usá *Exportar historial (JSON)* e *Importar historial* para pasarlos de uno a otro.

---

## Seguridad del modo local
- Solo arranca con `TIKTOK_COUNTER_LOCAL_MODE=true`. `NODE_ENV=development` **no** alcanza.
- Se niega a arrancar si detecta `NODE_ENV=production` o variables de Railway.
- Escucha **solo** en `127.0.0.1` o `::1`, así que no es accesible desde la red local ni desde Internet. Cualquier otro valor de `TIKTOK_COUNTER_HOST` se rechaza.
- Valida el encabezado `Host` (protección contra *DNS rebinding*).
- Sirve una lista cerrada de archivos del contador. No expone la API, el panel de admin, `.env` ni el código del servidor.
- Ningún encabezado HTTP enviado por el cliente puede activar el modo local.
- El servidor de producción (`src/server.js`) no lee estas variables. Su ruta `/conteo-tiktok` sigue protegida con `requireAuth` y `requireAdmin`, sin cambios.

---

## Reglas de conteo

### Reglas recomendadas (predeterminadas)
- **Código de voto:** `9009` por defecto, configurable. Se aceptan espacios entre dígitos (`9 0 0 9`), pero no dentro de otros números (`19009` y `990099` no cuentan).
- **Participantes:** se reconocen como **palabras completas** a partir del nombre y de sus variantes (`aroma` no cuenta para Roma ni `Tomasito` para Tomás). Ignora mayúsculas, tildes y caracteres Unicode "decorativos" (𝐇𝐮𝐠𝐨), y lee `0` como `o` (cada opción se puede desactivar).
- **Comentarios con varios participantes:** suman un voto a **cada** participante mencionado.
- **Límite por usuario y participante:** cada usuario puede votar a distintos participantes, pero cada participante recibe como máximo **N votos de ese usuario** (por defecto 1). El límite se aplica a cada combinación *(usuario, participante)*, nunca a la cantidad total de comentarios del usuario.
  - Se conservan los votos **más antiguos según la fecha del comentario** (ver *Orden por fecha*).
  - Un comentario que mezcla participantes ya votados y nuevos suma **solo a los nuevos** y queda como *Parcialmente válido*.
  - Si ningún participante del comentario puede recibir más votos, queda como *Excede el límite*. Si además el texto es igual a un comentario anterior del mismo usuario, queda como *Duplicado* (comentario repetido).
  - El usuario se identifica por la columna de usuario único (`Username` o `Unique ID`), sin distinguir mayúsculas, espacios ni `@`. Si solo hay nombre visible, se avisa que el límite no está garantizado.
  - Ejemplo (límite 1), usuario `esmeralda.amaroo`:
    - fila 198, `emily al 9009 iddy al 9009`: Emily +1, Iddy +1 (*Válido*);
    - fila 261, mismo texto: no suma nada (*Duplicado*);
    - fila 502, `cassie al 9009 eva al 9009`: Cassie +1, Eva +1 (*Válido*: son votos nuevos).
- **Máximo de votos contabilizables por usuario (opcional):** además del límite por participante, se puede activar un tope total de votos por usuario, configurable **entre 1 y 50** (por defecto desactivado, valor 10). Cuenta los votos aceptados de ese usuario a todos los participantes.
  - Se conservan los primeros (los más antiguos por fecha; ver *Orden por fecha*). En un comentario con varios participantes, cuentan los primeros mencionados hasta llegar al tope; el resto queda excluido (*Parcialmente válido* o *Excede el límite*).
  - Ejemplo con tope 3: `Emily 9009`, `Iddy 9009`, `Cassie 9009` suman; un cuarto comentario `Eva 9009` del mismo usuario se excluye con el motivo "Excede el máximo total de 3 votos por usuario".
- **Orden por fecha (predeterminado):** cuando un usuario supera un límite o hay duplicados, cuentan los comentarios **hechos antes**, sin importar en qué fila del archivo estén.
  - Se usa la columna de fecha. Formatos admitidos: `2026-11-03 21:15`, ISO con zona horaria, `03/11/2026 21:15` (también con año de 2 dígitos y AM/PM), Unix (`create_time`) y fechas reales de Excel.
  - Día/mes o mes/día: se detecta solo (por ejemplo, `13/11` solo puede ser día/mes). Si ninguna fecha lo aclara, se usa la opción *Fechas ambiguas* (por defecto día/mes) y se avisa.
  - Las filas sin fecha legible se procesan después de las fechadas, con aviso. Si el archivo no tiene columna de fecha, se usa el orden del archivo.
  - Se puede volver al orden del archivo en *Orden para decidir qué votos cuentan*.
  - La auditoría se sigue mostrando en el orden del archivo, ahora con una columna *Fecha*.
- **Votos sin usuario:** se rechazan por defecto (opción *Aceptar votos sin usuario*).
- **Duplicados:** filas idénticas y comentarios con un *Comment ID* ya visto (se conserva el primero). El *Video ID* nunca se toma como ID de comentario.
- **Registros que siempre se excluyen**, con su motivo en la auditoría: filas vacías, comentarios vacíos, celdas con error de Excel (`#N/A`, etc.), sin código y sin participante reconocido.

### Reglas originales
Ejecutan **exactamente** el algoritmo anterior (`public/js/tiktok-counter/core/legacy.js`), sin cambios: coincidencias parciales, 1 voto por participante y por usuario conservando el más reciente (si el usuario escribió un comentario con varios participantes, se conserva solo ese), y su propia detección de columnas. Las pruebas de regresión garantizan que los CSV que funcionaban dan los mismos resultados.

### Porcentajes y ranking
- Se calculan solo sobre votos válidos, con el método del resto mayor.
- Los participantes empatados muestran el **mismo** porcentaje. Si por eso la suma queda en 99,9 %, se aclara debajo del ranking.
- Ranking con empates (1, 1, 3). Ante un empate se mantiene el orden de la lista de participantes.

---

## Configuración
Cada opción indica si es **Solo visual** (muestra u oculta datos) o si **Afecta el conteo** (cambia qué votos valen). Al cambiar una regla, los resultados se recalculan con el archivo en memoria y el historial lo registra como *Reprocesamiento*. Las preferencias se guardan en el navegador.

## Unir varias exportaciones del mismo video
Cada exportación de ExportTok puede traer un conjunto distinto de comentarios: algunos que estaban en una exportación faltan en la siguiente. Si un participante "pierde" votos entre dos exportaciones, conviene unirlas.

- En **Importar**, elegí varias exportaciones a la vez, o usá **Agregar otra exportación del mismo video** después de importar la primera. No hay un máximo de exportaciones; el único límite es el total de 500.000 filas entre todas.
- Las columnas se alinean por nombre con las del primer archivo. Si una exportación tiene columnas distintas, se rechaza con un aviso y el resto del conteo sigue igual.
- Cada comentario cuenta **una sola vez**: las copias que ya estaban en otra exportación (mismo ID de comentario o fila idéntica) quedan en la auditoría como *Ya incluido desde otra exportación*.
- El orden por fecha y los límites por usuario se aplican sobre todas las exportaciones juntas.
- La vista previa muestra cuántos comentarios nuevos aporta cada archivo. En la auditoría, la fila se indica como `45 · arch. 2`, y la descarga incluye la columna *Archivo*.
- La unión se guarda en el historial como un conteo nuevo. Para cambiar el separador, la hoja o la fila de encabezados, reiniciá el conteo e importá de nuevo.

## Estados en la auditoría
| Estado | Significado |
|---|---|
| Válido | Todos los votos del comentario fueron aceptados. |
| Parcialmente válido | Algunos participantes recibieron el voto y otros ya habían alcanzado el límite. |
| Duplicado | Fila idéntica, ID de comentario repetido o comentario repetido del mismo usuario que no aporta votos nuevos. |
| Excede el límite | Ningún participante del comentario puede recibir más votos de ese usuario (por el límite por participante o por el máximo total por usuario). |
| Inválido | Fila vacía, comentario vacío, celda con error, sin código, sin participante o sin usuario. |

La columna **Votos** muestra con ✓ los participantes que recibieron el voto y con ✗ los excluidos por el límite. Los resultados, porcentajes, estadísticas, historial y exportaciones usan solo los votos aceptados.

## Historial
Guarda en IndexedDB, por cada conteo:
- identificador y fecha;
- nombre, formato, tamaño, hoja y SHA-256 del archivo;
- columnas usadas, totales y resultados;
- reglas y lista de participantes.

**No guarda usuarios ni comentarios.** Un archivo con el mismo SHA-256 que un conteo anterior se marca como *Reprocesamiento*. Reiniciar el conteo no borra el historial.

## Formatos admitidos
- CSV y TSV con coma, punto y coma, tabulación o `|`, en UTF-8, UTF-8 con BOM, UTF-16 o Windows-1252.
- Excel `.xlsx`, `.xls`, `.xlsm` (las macros se ignoran), `.xlsb` y `.ods`.
- Hasta 30 MB y 500.000 filas.
- Se puede elegir la hoja, la fila de encabezados, el separador y cada columna.

---

## Pruebas
```powershell
npm test
```
- **Regresión:** reglas originales contra una copia textual del contador anterior, con 5 CSV de ejemplo y 400 CSV aleatorios.
- **Motor recomendado:** normalización, duplicados, límites, codificaciones, archivos dañados, porcentajes y rendimiento (100.000 filas).
- **Excel:** se ejecutan después de `npm run contador:sheetjs`.
- **Servidor local:** loopback, flag, `Host`, rutas bloqueadas.
- **Producción:** `/conteo-tiktok` sigue exigiendo administrador. Requiere `npm install`.

## Archivos
```
public/conteo-tiktok.html              Página (misma URL que antes)
public/css/tiktok-counter.css          Estilos
public/js/conteo-tiktok.js             Punto de entrada
public/js/tiktok-counter/core/         Lógica de conteo (sin DOM; la usan ambos modos y las pruebas)
public/js/tiktok-counter/ui/           Interfaz
public/js/tiktok-counter/*-worker.js   Procesamiento en segundo plano (CSV/conteo y Excel)
public/vendor/sheetjs/                 SheetJS oficial (lo instala npm run contador:sheetjs)
scripts/tiktok-counter-local.mjs       Servidor local
scripts/tiktok-counter-sheetjs.mjs     Instalador verificado de SheetJS
contador-local.ini                      Configuración del modo local
Iniciar-contador.cmd                   Lanzador para Windows
test/tiktok-counter/                   Pruebas
```
