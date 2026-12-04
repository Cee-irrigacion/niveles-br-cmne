# -*- coding: utf-8 -*-
"""
Qué falta aguas abajo de la BR 33 (04/12/2026).

En tiempo seco el modelo daba la BR 33 bastante más lejos de la tapa que lo medido, casi sin moverse aunque
lloviera. Dos pistas del perfil de AySAM del 23/10/2026 (BR 33 a BR 40, en Cloaca Máxima Digital):
  1. Los fondos de BR 33 a BR 37 bajan parejo; en la capa hay un escalón de 0,33 m a la salida de BR 33 (bocas
     selladas BR 34–36 con cotas que no cierran). Un escalón así fija el nivel en BR 33 (el agua «cae» ahí).
  2. El perfil midió el líquido muy arriba en BR 37 y BR 40: la colectora va en carga aguas abajo de BR 37, más
     allá del embanque del modelo (que termina en BR 38).
Resultado (04/12/2026): el escalón no cambia nada; un embanque aguas abajo sí, pero con umbral (≤0,15 D nada,
0,30 D lleva la BR 33 al rango medido y sube de más la BR 8) y saltos entre caño en carga y libre en el medio.
Hacen falta datos de AySAM aguas abajo de BR 37 (ver modelo/LEEME.md). Resultados en privado/modelo/aguas_abajo*.log.

Corre el día seco con variantes y compara con las mediciones en horario de tarde y noche, cuando el caudal seco
es parecido (las mediciones son privadas: se leen de privado/modelo/contraste.json si está).
Uso: py -3.11 modelo/aguas_abajo.py   →   privado/modelo/aguas_abajo.json y .log
"""
import io, json, os, sys, statistics
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca
from correr import correr

VARIANTES = [
    ("base", {}),
    ("perfil", {"perfil_br33": True}),
    ("perfil+abajo0,30", {"perfil_br33": True, "emb_abajo": 0.30}),
    ("perfil+abajo0,45", {"perfil_br33": True, "emb_abajo": 0.45}),
]
# Segunda tanda: con 0,30 abajo la BR 33 da bien pero la BR 8 sube de más; se reparte el embanque.
VARIANTES_2 = [
    ("arriba0,15+abajo0,20", {"perfil_br33": True, "sedimento": 0.15, "emb_abajo": 0.20}),
    ("arriba0,00+abajo0,25", {"perfil_br33": True, "sedimento": 0.0001, "emb_abajo": 0.25}),
    ("arriba0,30+abajo0,15", {"perfil_br33": True, "sedimento": 0.30, "emb_abajo": 0.15}),
    ("arriba0,20+abajo0,20", {"perfil_br33": True, "sedimento": 0.20, "emb_abajo": 0.20}),
]
if len(sys.argv) > 1 and sys.argv[1] == "2": VARIANTES = VARIANTES_2
# Horas del día donde comparar (las mediciones de tarde y noche del 30/11, 01/12 y 02/12 caen ahí).
HORAS = [16, 17, 18, 19, 20, 21, 22]


def leer(filas, br, hora):
    """Mediana de la distancia tapa → agua en la BR, de hora a hora+0:30 del primer día."""
    v = [f["d%d" % br] for f in filas if f["t"].day == filas[0]["t"].day and f["t"].hour == hora and f["t"].minute <= 30]
    return round(statistics.median(v), 2) if v else None


def principal():
    C = cuenca.Cuenca()
    out, log = {}, []
    for nombre, p in VARIANTES:
        r = correr(C, {}, p, horas=24, nombre="aguas_abajo_" + nombre.replace(",", "").replace("+", "_"))
        out[nombre] = {br: {h: leer(r["filas"], br, h) for h in HORAS} for br in cuenca.BOCAS}
        lin = "%-18s (%4.0f s) " % (nombre, r["seg"]) + " | ".join(
            "BR%d %s" % (br, " ".join("%.2f" % out[nombre][br][h] for h in HORAS)) for br in (8, 33))
        print(lin, flush=True); log.append(lin)
    os.makedirs(cuenca.SALIDA, exist_ok=True)
    suf = "_2" if VARIANTES is VARIANTES_2 else ""
    json.dump({"horas": HORAS, "variantes": out}, io.open(os.path.join(cuenca.SALIDA, "aguas_abajo%s.json" % suf), "w", encoding="utf-8"), indent=1)
    io.open(os.path.join(cuenca.SALIDA, "aguas_abajo%s.log" % suf), "w", encoding="utf-8").write("\n".join(log) + "\n")


if __name__ == "__main__":
    principal()
