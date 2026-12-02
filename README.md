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

## Cómo se mide

El nivel que informa el operador es la **distancia de la tapa al agua**, en metros, tomada con cinta. Cuanto más chico el número, más alta está el agua.

- Margen = medido − nivel crítico. En cero o menos, corresponde pedir el plan de contingencia.
- La app guarda la medida tal como se leyó; todo lo demás se calcula.

Los cortes de «atención» (30 cm antes del crítico) y de «dato viejo» (2 horas con un evento en curso) son provisorios y están en `CONFIG`, al comienzo de `src/logica.js`.

## Pruebas

Hace falta Node 20 o más nuevo. No hay dependencias que instalar.

```
node --test pruebas/logica.test.mjs
```

## Privacidad

La app no usa cookies ni analítica y no guarda datos personales más allá del nombre de quien carga una medición.
