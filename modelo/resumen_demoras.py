# -*- coding: utf-8 -*-
"""Cuántas horas tarda en notarse en las bocas lo que llueve en cada zona, juntando todas las corridas del modelo.

Criterio: «se nota» = la primera vez que el agua en la BR 8 está 5 cm más arriba que el mismo día sin lluvia
(mediana de 15 min, para no contar picos numéricos). La BR 8 es la primera de las cuatro que toca la onda.
Corridas que cuentan: lluvias de 15 y 30 mm (las de 5 mm casi no mueven las bocas y su «se nota» cae donde cae el
ruido), en las horas de comienzo de demoras.py (3, 14 y 20 h, con sus variantes) y de respuesta.py (2, 8, 14 y 20 h).
Rango por punto del pronóstico = del percentil 10 al 90 de todas esas corridas, redondeado a la media hora hacia
afuera. Así un par de corridas raras no lo estiran, pero entra casi todo lo que puede pasar.

Uso: python modelo/resumen_demoras.py   (lee privado/modelo/demoras.json y respuesta.json)
"""
import json, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca

PUNTO = {"GUA": "Guaymallén", "MAI": "Godoy Cruz y Maipú", "GCZ": "Godoy Cruz y Maipú", "LUJ": "Luján y Chacras", "LJM": "Luján y Chacras"}
MM_MIN = 15


def pct(v, p):
    v = sorted(v); x = p * (len(v) - 1); i = int(x)
    return v[i] if i + 1 >= len(v) else v[i] + (x - i) * (v[i + 1] - v[i])


horas = {}     # zona → [(horas hasta que se nota, origen)]
def anotar(zona, h, origen):
    horas.setdefault(zona, []).append((h, origen))


dem = os.path.join(cuenca.SALIDA, "demoras.json")
if os.path.exists(dem):
    for c in json.load(open(dem, encoding="utf-8"))["corridas"]:
        m = c["medidas"]["d8"]
        if c["zona"] in PUNTO and c["mm"] >= MM_MIN and m.get("se_nota_min") is not None:
            anotar(c["zona"], m["se_nota_min"] / 60, "demoras %s %02d h %d mm" % (c["variante"], c["hora"], c["mm"]))
res = os.path.join(cuenca.SALIDA, "respuesta.json")
if os.path.exists(res):
    r = json.load(open(res, encoding="utf-8"))
    for z, por_hora in r["resp"].items():
        for h, por_mm in por_hora.items():
            for mm, bocas in por_mm.items():
                if int(mm) < MM_MIN: continue
                d = bocas["8"]; i = next((j for j, v in enumerate(d) if v >= 0.05), None)
                if i is not None: anotar(z, i * r["paso_min"] / 60, "respuesta %s h %s mm" % (h, mm))

out = {"criterio": "BR 8 sube 5 cm sobre el mismo día sin lluvia; lluvias de %d mm o más; percentil 10 a 90" % MM_MIN, "zonas": {}, "puntos": {}}
print("%-6s %4s  %s" % ("zona", "n", "se nota en BR 8 (h): mín / p10 / mediana / p90 / máx"))
for z in sorted(horas):
    v = [x[0] for x in horas[z]]
    fila = [min(v), pct(v, .1), pct(v, .5), pct(v, .9), max(v)]
    out["zonas"][z] = {"n": len(v), "h": [round(x, 2) for x in fila]}
    print("%-6s %4d  %s" % (z, len(v), " / ".join("%4.1f" % x for x in fila)))
for p in sorted(set(PUNTO.values())):
    v = [x[0] for z in horas if PUNTO[z] == p for x in horas[z]]
    if not v: continue
    rango = [math.floor(pct(v, .1) * 2) / 2, math.ceil(pct(v, .9) * 2) / 2]
    out["puntos"][p] = {"n": len(v), "rango_h": rango, "mediana_h": round(pct(v, .5), 1)}
    print("%-20s %3d corridas: entre %g y %g h (mediana %.1f)" % (p, len(v), rango[0], rango[1], pct(v, .5)))
json.dump(out, open(os.path.join(cuenca.SALIDA, "demoras_resumen.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
