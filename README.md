# Niveles en bocas de registro · Colectora Máxima Noreste

Aplicación web para celular de la Dirección de Regulación y Control de Agua y Saneamiento (DIRCAS) del Departamento General de Irrigación de Mendoza.

Tiene dos partes:

- **Cargar:** personal del operador, parado junto a una boca de registro, anota la distancia de la tapa al agua. La app le arma el mensaje para el grupo de avisos. Las maniobras de los planes se cargan con dos toques, y las mediciones que llegaron sólo por el grupo de WhatsApp se pueden pegar tal como vienen.
- **Ver:** arriba, un tablero de situación (estado general, planes A y B, margen de cada boca, lluvia pronosticada y qué hay que hacer); debajo, cada boca en un esquema y en un mapa, con su estado respecto del nivel crítico y cómo viene evolucionando. Un dato viejo nunca se muestra como si fuera de ahora.

Sirve de apoyo al protocolo de contingencias de la colectora (Resolución 1328/26 del DGI), que pide dar vista al DGI de los niveles en las bocas que disparan los planes.

## Estado

Fase 2: la app ya lee y escribe en la base (Supabase), con clave de acceso y cola de envíos para cuando no hay señal. Todavía no está publicada para uso en la calle.

El mismo archivo `src/maqueta.html` sirve para dos cosas: la **app real** (`docs/index.html`, que lee todo de la base) y la **maqueta** con los datos de una tormenta (sólo se arma con los datos de trabajo).

## Qué hay en este repositorio y qué no

Sólo código. **No se publican** las mediciones, el catastro de bocas del operador ni las notas internas de trabajo: esos archivos existen en la copia de trabajo y están excluidos en `.gitignore`. Por eso la maqueta no se puede armar a partir de este repositorio solo.

| Archivo | Qué es |
|---|---|
| `src/logica.js` | Reglas de cálculo: margen, estado, velocidad, avisos de carga, mensaje para el grupo |
| `src/maqueta.html` | Pantallas (Ver, Cargar y entrada con clave), para la app real y la maqueta |
| `src/conexion.js` | Conexión con la base: clave, copia de los datos en el celular y cola de envíos sin señal |
| `conexion.json` | Dirección de la base y su clave **pública** (pensada para ir en el código: la seguridad la dan las funciones con clave) |
| `docs/index.html` | La app real armada, lista para publicar con GitHub Pages. No lleva datos |
| `herramientas/extraer_datos.mjs` | Prepara los datos base (bocas, calles, planes) desde el proyecto que los tiene |
| `herramientas/armar.mjs` | Arma la app real (`docs/index.html`) y, si están los datos, la maqueta |
| `herramientas/servidor_prueba.mjs` | Imita la base en la PC (PostgreSQL embebido) para probar sin tocar la real; puede simular falta de señal |
| `pruebas/logica.test.mjs` | Pruebas de las reglas, con valores de ejemplo |
| `base/01_esquema.sql` | Esquema de la base (tablas, permisos y funciones de la app) |
| `base/02_capas.sql` | Capas del mapa guardadas en la base, detrás de la clave |
| `base/03_fotos.sql` | Fotos de las mediciones (dentro de la base, detrás de la clave) y distancia del celular a la boca en la planilla |
| `base/04_lluvia.sql` | Lluvia de estaciones de AEMSA (tabla, clave de tipo «sensor» y funciones). Sólo con autorización de AEMSA |
| `base/05_pronostico.sql` | Pronóstico de lluvia de Open-Meteo: cada corrida queda guardada (registro para comparar con los niveles) |
| `herramientas/pronostico.mjs` y `.github/workflows/pronostico.yml` | Recolector del pronóstico: cada hora baja la lluvia de las próximas 48 h en cuatro puntos del Gran Mendoza, Luján incluido |
| `base/06_modelo.sql` | Modelo lluvia → bocas: tabla de respuesta (se carga aparte, desde un archivo privado) y último pronóstico por conjuntos |
| `modelo/` | Modelo hidráulico de toda la cuenca de la colectora (EPA SWMM, con pyswmm): arma la tabla de respuesta. Lee la red de Cloaca Máxima Digital; lo que produce tiene geometría de AySAM y queda fuera del repositorio. Ver `modelo/LEEME.md` |
| `herramientas/sql_modelo.mjs` | Pasa la tabla de respuesta a un SQL privado para cargarla en la base |
| `.github/workflows/lluvia.yml` | Recolector de lluvia cada 10 min. Apagado hasta que la variable `AEMSA_AUTORIZADO` valga `si` |
| `pruebas/conexion.test.mjs` | Pruebas de la conexión y la cola sin señal |
| `herramientas/semilla_sql.mjs` | Arma el SQL de la carga inicial a partir de los datos de trabajo |
| `pruebas/base.test.mjs` | Pruebas del esquema en un PostgreSQL embebido |

## Cómo se mide

El nivel que informa el operador es la **distancia de la tapa al agua**, en metros, tomada con cinta. Cuanto más chico el número, más alta está el agua.

- Margen = medido − nivel crítico. En cero o menos, corresponde pedir el plan de contingencia.
- La app guarda la medida tal como se leyó; todo lo demás se calcula.

El corte de «atención» (30 cm antes del crítico) es provisorio. También los avisos de lluvia pronosticada: «posible» desde 5 mm en 6 h o 10 mm en 24 h, «fuerte» desde 15 mm en 6 h o 25 mm en 24 h (pronóstico de Open-Meteo, licencia CC BY 4.0; no ve bien las tormentas puntuales). «Dato viejo»: más de 2 horas con un evento en curso, más de 8 sin evento. Con un plan en marcha, la app indica cortar el bombeo 1 hora después de que todas sus bocas vuelven a estar por encima del crítico (criterio de DIRCAS, 02/12/2026). Todo eso está en `CONFIG`, al comienzo de `src/logica.js`.

## Base de datos

La base vive en Supabase (PostgreSQL). El esquema está en [`base/01_esquema.sql`](base/01_esquema.sql) y no contiene datos.

- **Nadie lee ni escribe las tablas desde internet.** La app sólo llama a las funciones `app_*`, y cada una pide una clave: de **carga** (cuadrillas), de **visor** (quien mira) o de **administración** (DIRCAS).
- Las claves se crean desde el SQL Editor de Supabase con `select crear_clave('carga', 'Cuadrillas AySAM');`. Se muestran una sola vez y en la base queda sólo su hash. Para darla de baja: `select baja_clave(<id>);`.
- **Nada se borra.** Una carga equivocada se anula, con quién y por qué, y queda el rastro.
- Si el celular reintenta un envío, no se duplica: cada medición lleva un identificador que genera el propio celular.
- `app_latido()` no devuelve datos: sirve para que el plan gratuito no pause el proyecto por inactividad.

Instalación en un proyecto nuevo: SQL Editor → pegar `base/01_esquema.sql` → Run, después `base/02_capas.sql`, `base/03_fotos.sql`, `base/04_lluvia.sql`, `base/05_pronostico.sql` y `base/06_modelo.sql` (más la tabla de respuesta, que se arma con `modelo/respuesta.py` y `herramientas/sql_modelo.mjs`). La carga de bocas y del histórico se arma con `herramientas/semilla_sql.mjs` a partir de los datos de trabajo, que no están en el repositorio.

## Pruebas

Hace falta Node 20 o más nuevo.

```
npm install
npm test
```

`pruebas/logica.test.mjs` prueba las reglas de cálculo. `pruebas/conexion.test.mjs` prueba la conexión y la cola de envíos. `pruebas/base.test.mjs` instala el esquema en un PostgreSQL embebido (PGlite) y prueba permisos, claves, cargas, reintentos y anulaciones.

## Privacidad

La app no usa cookies ni analítica y no guarda datos personales más allá del nombre de quien carga una medición.

Para probar la app en la PC sin tocar la base real: `npm run prueba-local` y abrir http://127.0.0.1:8766/app.html (las claves de prueba salen en la consola).
