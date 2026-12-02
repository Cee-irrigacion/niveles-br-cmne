# Niveles en bocas de registro · Colectora Máxima Noreste

Aplicación web para celular de la Dirección de Regulación y Control de Agua y Saneamiento (DIRCAS) del Departamento General de Irrigación de Mendoza.

Tiene dos partes:

- **Cargar:** personal del operador, parado junto a una boca de registro, anota la distancia de la tapa al agua. La app le arma el mensaje para el grupo de avisos.
- **Ver:** quien sigue la contingencia ve cada boca en un esquema y en un mapa, con su estado respecto del nivel crítico y cómo viene evolucionando.

Sirve de apoyo al protocolo de contingencias de la colectora (Resolución 1328/26 del DGI), que pide dar vista al DGI de los niveles en las bocas que disparan los planes.

## Estado

Maqueta navegable (fase 1). **Todavía no hay base de datos:** lo que se carga queda en el navegador de quien prueba. La siguiente fase conecta la carga a una base compartida.

## Qué hay en este repositorio y qué no

Sólo código. **No se publican** las mediciones, el catastro de bocas del operador ni las notas internas de trabajo: esos archivos existen en la copia de trabajo y están excluidos en `.gitignore`. Por eso la maqueta no se puede armar a partir de este repositorio solo.

| Archivo | Qué es |
|---|---|
| `src/logica.js` | Reglas de cálculo: margen, estado, velocidad, avisos de carga, mensaje para el grupo |
| `src/maqueta.html` | Pantallas de la maqueta |
| `herramientas/extraer_datos.mjs` | Prepara los datos base (bocas, calles, planes) desde el proyecto que los tiene |
| `herramientas/armar.mjs` | Junta código y datos en una sola página |
| `pruebas/logica.test.mjs` | Pruebas de las reglas, con valores de ejemplo |
| `base/01_esquema.sql` | Esquema de la base (tablas, permisos y funciones de la app) |
| `herramientas/semilla_sql.mjs` | Arma el SQL de la carga inicial a partir de los datos de trabajo |
| `pruebas/base.test.mjs` | Pruebas del esquema en un PostgreSQL embebido |

## Cómo se mide

El nivel que informa el operador es la **distancia de la tapa al agua**, en metros, tomada con cinta. Cuanto más chico el número, más alta está el agua.

- Margen = medido − nivel crítico. En cero o menos, corresponde pedir el plan de contingencia.
- La app guarda la medida tal como se leyó; todo lo demás se calcula.

Los cortes de «atención» (30 cm antes del crítico) y de «dato viejo» (2 horas con un evento en curso) son provisorios y están en `CONFIG`, al comienzo de `src/logica.js`.

## Base de datos

La base vive en Supabase (PostgreSQL). El esquema está en [`base/01_esquema.sql`](base/01_esquema.sql) y no contiene datos.

- **Nadie lee ni escribe las tablas desde internet.** La app sólo llama a las funciones `app_*`, y cada una pide una clave: de **carga** (cuadrillas), de **visor** (quien mira) o de **administración** (DIRCAS).
- Las claves se crean desde el SQL Editor de Supabase con `select crear_clave('carga', 'Cuadrillas AySAM');`. Se muestran una sola vez y en la base queda sólo su hash. Para darla de baja: `select baja_clave(<id>);`.
- **Nada se borra.** Una carga equivocada se anula, con quién y por qué, y queda el rastro.
- Si el celular reintenta un envío, no se duplica: cada medición lleva un identificador que genera el propio celular.
- `app_latido()` no devuelve datos: sirve para que el plan gratuito no pause el proyecto por inactividad.

Instalación en un proyecto nuevo: SQL Editor → pegar `base/01_esquema.sql` → Run. La carga de bocas y del histórico se arma con `herramientas/semilla_sql.mjs` a partir de los datos de trabajo, que no están en el repositorio.

## Pruebas

Hace falta Node 20 o más nuevo.

```
npm install
npm test
```

`pruebas/logica.test.mjs` prueba las reglas de cálculo. `pruebas/base.test.mjs` instala el esquema en un PostgreSQL embebido (PGlite) y prueba permisos, claves, cargas, reintentos y anulaciones.

## Privacidad

La app no usa cookies ni analítica y no guarda datos personales más allá del nombre de quien carga una medición.
