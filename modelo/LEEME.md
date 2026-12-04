# Modelo lluvia → bocas (fase 1)

Cuánto tarda y cuánto sube el agua en las BR 8, 9, 11 y 33 cuando llueve en cada parte de la cuenca. Es la base
para pasar del pronóstico de lluvia a una probabilidad de llegar al nivel crítico en cada boca.

Los archivos que arma (`.inp`, estados guardados, resultados) van a `privado/modelo/`: tienen la geometría de AySAM
y no se suben al repositorio público. El código lee los datos de Cloaca Máxima Digital sin modificarlos.

## Qué hay entre la lluvia y la boca: las variables

El tiempo que tarda una tormenta en hacer subir una boca es la suma de cinco tramos. Cada uno depende de variables
distintas:

| Tramo | De qué depende | Cómo entra al modelo |
|---|---|---|
| 1. Lluvia → caño | Cuánta lluvia entra a una cloaca separativa (conexiones pluviales clandestinas, tapas, patios, infiltración por juntas). Tiene una parte rápida (minutos a 1 h), una media (horas) y una lenta (días) | Hidrogramas unitarios RTK de EPA SWMM (R, T, K) por zona. **Supuesto a calibrar**: R total 4,5 % (2 + 1,5 + 1), T = 0,75 / 2,5 / 8 h |
| 2. Dentro de cada barrio | Largo y pendiente de los caños chicos | Toda la red dibujada (≈2.000 tramos), ruteada con onda dinámica: el viaje sale del cálculo, no se supone |
| 3. Red municipal de Luján (no dibujada) | Largo, diámetro y pendiente de sus colectores hasta los 4 puntos de vuelco | Colector equivalente por punto de vuelco: 8 km (prueba 5 y 11), Ø600, del centro de Luján (952 m) al punto de vuelco. Área proporcional a su población equivalente (110.769 hab → 633 ha) |
| 4. Rama Maipú → colectora | Diámetros, pendientes y rugosidad de unos 20 km de colector; caudal de base del momento (de día corre más rápido); si se llena, entra en carga | Geometría de Cloaca Máxima Digital. Rugosidad por material y estado (prueba con n = 0,015) |
| 5. Colectora hasta la boca | Pendiente casi nula entre BR 8 y BR 33, embanque, lo que pasa aguas abajo (El Paramillo, Plan A, Plan B) | Cotas de intradós de AySAM del modelo del corredor. Embanque de 0,30 D entre Severo del Castillo y Reconquista (estado F del corredor; prueba limpia y 0,40 D) |

Y tres condiciones de partida:

- **Hora del día.** El caudal de base cambia de ~1.100 l/s (madrugada) a ~2.400 l/s (siesta) en la BR 8. Con más
  caudal el agua corre más rápido, pero queda menos lugar. Se prueba con lluvia a las 3, 14 y 20 h.
- **Tamaño de la tormenta.** Una tormenta chica viaja como onda en caño parcialmente lleno; una grande llena los
  caños, entra en carga y desborda en el camino: llega antes al máximo pero se achata. Se prueba con 5, 15 y 30 mm
  en 1 h, y 15 mm en 3 h.
- **Estado de la colectora.** El embanque decide cuán cerca del crítico está la boca antes de llover. Es la
  variable que más pesa en el nivel: con caño limpio el modelo da el agua a 3,6–4,1 m de la tapa en la BR 8 en
  tiempo seco; con 0,30 D, a 1,9–3,7 m; con 0,50 D, la boca rebalsa en seco.

## Correcciones a los datos de la red (para que el modelo corra)

- Cotas de intradós que no cierran con el terreno (4 tramos con errores de hasta 100 m): se reemplazan por terreno −
  tapada − diámetro.
- Donde el terreno dice que el caño sube (159 tramos con más de 3 m de diferencia, sobre todo en Luján y en el
  enlace de 2,1 km que lleva Chacras a Maipú): una cloaca a gravedad baja siempre, se supone el caño más profundo.
- 408 caños no llevan el pico seco que les asigna el modelo de población (por ejemplo un Ø250 con 39.000 habitantes
  en La Puntilla). La red real no desborda todos los días en seco, así que se agrandan al diámetro comercial que lo
  lleve. Es una corrección de capacidad, no de trazado: casi no cambia el tiempo de viaje.

## Archivos

- `cuenca.py`: arma el `.inp` de toda la cuenca, con lluvia por zona.
- `correr.py`: lo corre con pyswmm y devuelve la distancia tapa → agua en las bocas.
- `demoras.py`: experimentos de demora (lluvia en una sola zona por vez).
- `respuesta.py`: tabla de respuesta para la app (cada zona, 4 horas de comienzo, 5/15/30 mm, cada 15 min, 30 h).
- `resumen_demoras.py`: junta las demoras de todas las corridas y da el rango por punto del pronóstico.
- `contraste.py`: compara con los niveles medidos del 30/11 al 02/12 usando la lluvia de seis modelos meteorológicos.
- `estabilidad.py`: prueba de opciones del cálculo en el tramo en carga.

## Estabilidad del cálculo

Con paso de 5 s el tramo embancado, que trabaja en carga, daba saltos de hasta 0,45 m entre una muestra y la
siguiente sin que cambiara nada. Se probó el método SLOT de SWMM (peor: saltos de 1 a 3 m) y paso de 2 s con
amortiguación inercial completa y alargamiento de conductos de 5 s: los saltos bajan a 0,22 m y la respuesta a la
lluvia de Guaymallén queda igual (1,64 → 1,67 m). Se adoptó el paso de 2 s. Igual, las series se leen con mediana de
15 min. Una subida de 2,37 m con 30 mm en Luján a las 3 h que había salido antes era un salto numérico.

## Resultados (03/12/2026, sin calibrar)

### Cuánto tarda en notarse

«Se nota» = la BR 8 queda 5 cm más arriba que el mismo día sin lluvia. Lluvias de 15 y 30 mm; todas las horas de
comienzo y variantes (caño limpio, embanque 0,40 D, 15 mm en 3 h, suelo más rápido y más lento, red de Luján de 5 y
11 km, rugosidad 0,015). Rango = percentil 10 a 90.

| Punto del pronóstico | Zonas | Corridas | Rango (h) | Mediana (h) | Más rápida / más lenta (h) |
|---|---|---|---|---|---|
| Guaymallén | Guaymallén | 22 | 0,5 a 1,5 | 1,1 | 0,5 / 1,8 |
| Godoy Cruz y Maipú | Maipú, Godoy Cruz | 36 | 2 a 5 | 3,8 | 1,8 / 8,7 |
| Luján y Chacras | Luján (red de AySAM y municipal) | 36 | 3 a 6 | 4,2 | 0,8 / 8,2 |

Es lo que usa la app en `CONFIG.DEMORA_PUNTO_H`. Las corridas más lentas (8 a 9 h) son las de embanque 0,40 D: ahí
la BR 8 ya está a ~0,5 m de la tapa en seco, más arriba que el crítico, así que «cuándo se nota» deja de tener sentido.
Lo que más mueve la demora dentro del rango es la hora del día y la rugosidad (n = 0,015 suma ~1 h en Maipú y
Luján); la respuesta del suelo (RTK rápido o lento) y el largo de la red de Luján (5 a 11 km) la mueven menos de
1 h. Lluvia de 15 mm repartida en 3 h en vez de 1 h: se nota ~0,5–1 h más tarde.

El supuesto anterior (Luján y Chacras, 4 a 9 h) salía de dividir ~24–28 km de caños por la velocidad del agua en
tiempo seco (~0,8–1 m/s), con un mínimo puesto a ojo para la tormenta. El modelo da menos porque en tormenta los
caños van más llenos y más rápido, y porque lo que se ve en la boca no es el agua de Luján sino la onda de presión
que empuja: llega antes que el agua misma.

### Lo que más pesa: la colectora va casi llena de día

- En tiempo seco, con embanque de 0,30 D, el agua en la BR 8 está a 1,7–1,9 m de la tapa de 12 a 24 h y baja a
  3,6–3,8 m de 3 a 8 h. De día la colectora trabaja al límite (~2.000–2.400 l/s en la BR 8).
- Si llueve de tarde o de noche, lo que trae la lluvia no puede pasar: queda guardado en los caños de arriba y la
  boca no baja a la madrugada como siempre. La mayor diferencia con un día seco aparece entre las 2 y las 4 h,
  aunque haya llovido a las 14 h. Coincide con lo medido en el evento del 01/12, cuando la BR 8 no bajó en toda
  la noche.
- Con el caño limpio la misma lluvia de 15 mm sube la BR 8 10–35 cm en lugar de 65–180 cm y el máximo llega a las
  3–5 h, sin quedar cargada hasta la madrugada. El embanque es la variable que manda.
- Por zona, 30 mm en 1 h a la siesta suben la BR 8 (sobre el día seco): Guaymallén 2,4 m, Luján municipal 1,7 m,
  Maipú 1,1 m, Luján AySAM 0,8 m, Godoy Cruz 0,7 m. Guaymallén está encima de las bocas y pega primero y más fuerte.

### Contra lo medido (30/11 al 02/12)

Las mediciones son privadas: la comparación completa queda en `privado/modelo/contraste.json`. En resumen:

- 02/12 a la tarde, con la lluvia de modelo que mejor ajusta: las primeras horas dan bien; después lo medido baja
  más rápido que el modelo (posible bombeo, lluvia de Luján sobreestimada o respuesta del suelo más rápida).
- 01/12 al anochecer: ningún modelo meteorológico pone lluvia que explique la subida medida. Hace falta la lluvia
  observada.
- BR 33: el modelo la da bastante más baja (más lejos de la tapa) que lo medido, en todas las corridas. Falta algo
  aguas abajo de la BR 33 (embanque, una restricción o el nivel en El Paramillo). Es lo primero a calibrar en la
  fase 2.

### Qué hay aguas abajo de la BR 33 (04/12/2026, `aguas_abajo.py`)

- En la capa, la salida de la BR 33 tiene un escalón de 0,33 m y las bocas selladas BR 34–36 tienen cotas que no
  cierran. El perfil de AySAM del 23/10/2026 muestra fondos parejos de BR 33 a BR 37. Con fondos parejos
  (`perfil_br33`) el modelo **no cambia**: el escalón no era la causa.
- El mismo perfil midió el líquido muy arriba en BR 37 y BR 40: la colectora va **en carga aguas abajo de BR 37**,
  donde el modelo la tenía limpia. Con embanque también aguas abajo (`emb_abajo`) la BR 33 sube al rango medido,
  pero con umbral: hasta 0,15 D no cambia nada; con 0,30 D la BR 33 da bien y la BR 8 queda arriba del crítico todo
  el día (no se mide eso); entre 0,20 y 0,25 D el modelo salta entre caño en carga y libre (más de 1 m en pocas
  horas de tiempo seco). Repartir el embanque a ciegas no da una respuesta única.
- **Lo que hay que pedir a AySAM:** cuándo y con qué caudal se midió el líquido del perfil; estado (video o
  medición de embanque) de BR 33 a BR 40 y siguiendo por Humberto Primo; niveles en alguna boca aguas abajo de
  BR 40 y en la llegada a El Paramillo. Con eso se pone la restricción donde está y se recalibra.
- La tabla que usa la app (`respuesta.json`, versión 2026-12-03 14:05) **no cambia**: sigue con el embanque de
  0,30 D sólo hasta BR 38. Para la BR 33 sus números son los menos confiables.

### Qué falta (fase 2)

- Calibrar R, T y K con lluvia observada (AEMSA desde el 02/12; pedir la del 30/11 y 01/12) y los niveles medidos.
- Medir o estimar el embanque real entre la BR 8 y la BR 33, y lo que pasa aguas abajo de la BR 33.
- Dibujar la red municipal de Luján en lugar de los colectores equivalentes.
