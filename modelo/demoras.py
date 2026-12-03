# -*- coding: utf-8 -*-
"""Experimentos de demora: hace llover en UNA zona por vez (y en todas juntas) y mide, en las bocas y en la colectora,
cuándo empieza a subir el agua, cuándo llega al máximo y cuánto sube. Resultado: privado/modelo/demoras.json.

Uso: python modelo/demoras.py [rapido]
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca
from pyswmm import Simulation, Nodes, Links

C = cuenca.Cuenca()
OUT = cuenca.SALIDA
HORAS_INICIO = [3, 14, 20]           # madrugada (caudal mínimo), siesta (máximo), noche
ZONAS = ["LJM", "LUJ", "MAI", "GCZ", "GUA", "TODAS"]
LAMINAS = [5, 15, 30]                # mm caídos en 1 h
FECHA = "11/30/2026"


def rama_j02():
    # la rama que llega a la colectora en J02 desde Maipú y Luján (la de más población)
    j2 = C.pos[C.cadena[2]]
    hijos = [k for k in C.arriba[j2] if k not in C.en_cadena]
    return "C%d" % C.T[max(hijos, key=lambda k: C.T[k]["pu"])]["id"]


LINKS = {"Q_BR8": "C21421", "Q_rama_Maipu_Lujan": rama_j02(), "Q_cabecera": "C%d" % C.cadena[0]}


def spinup(p=None, tag="base"):
    hot = {h: os.path.join(OUT, "hot_%s_%02d.hsf" % (tag, h)) for h in HORAS_INICIO}
    if all(os.path.exists(f) for f in hot.values()): return hot
    txt = C.armar({}, p, inicio="11/28/2026 00:00", horas=2 * 24 + 21)
    ruta = os.path.join(OUT, "spinup.inp"); open(ruta, "w").write(txt)
    pend = dict(hot)
    with Simulation(ruta) as sim:
        sim.step_advance(300)
        for _ in sim:
            t = sim.current_time
            if t.day == 30 and t.minute == 0 and t.hour in pend:
                sim.save_hotstart(pend.pop(t.hour))
    return hot


def correr(lluvia, hora, hot, p=None, nombre="esc", horas=30):
    txt = C.armar(lluvia, p, inicio="%s %02d:00" % (FECHA, hora), horas=horas, hotstart=hot)
    ruta = os.path.join(OUT, nombre + ".inp"); open(ruta, "w").write(txt)
    serie = []
    with Simulation(ruta) as sim:
        N, L = Nodes(sim), Links(sim)
        bocas = {br: (N[n], prof) for br, (n, prof, crit) in cuenca.BOCAS.items()}
        lk = {k: L[v] for k, v in LINKS.items()}
        sim.step_advance(300)
        for _ in sim:
            f = {"min": round((sim.current_time - sim.start_time).total_seconds() / 60)}
            for br, (nd, prof) in bocas.items(): f["d%d" % br] = prof - nd.depth
            for k, l in lk.items(): f[k] = l.flow
            serie.append(f)
    return serie


def mediana3(v):
    return [sorted(v[max(0, i - 1):i + 2])[len(v[max(0, i - 1):i + 2]) // 2] for i in range(len(v))]


def medir(serie, base, claves):
    """Sobre la mediana móvil de 15 min (descarta picos numéricos de una sola muestra)."""
    out = {}
    serie = [dict(s) for s in serie]; base = [dict(b) for b in base]
    for k in claves:
        for lista in (serie, base):
            m = mediana3([x[k] for x in lista])
            for x, v in zip(lista, m): x[k] = v
    for k in claves:
        delta = [(b[k] - s[k]) if k.startswith("d") else (s[k] - b[k]) for s, b in zip(serie, base)]
        mx = max(delta); imx = delta.index(mx)
        umbral = 0.02 if k.startswith("d") else 20.0      # 2 cm o 20 l/s
        # empieza a subir: cuando pasa el 10 % de lo que va a subir (y por lo menos el umbral), sin contar ruido
        ini = next((serie[i]["min"] for i, v in enumerate(delta) if v >= max(umbral, 0.1 * mx) and i <= imx), None)
        # fin: después del máximo, cuando vuelve a menos de la mitad
        fin = next((serie[i]["min"] for i in range(imx, len(delta)) if delta[i] < mx / 2), None)
        # se nota: primera vez que sube 5 cm (o 50 l/s) sobre el mismo día sin lluvia
        nota = next((serie[i]["min"] for i, v in enumerate(delta) if v >= (0.05 if k.startswith("d") else 50.0)), None)
        out[k] = {"inicio_min": ini, "se_nota_min": nota, "pico_min": serie[imx]["min"] if mx >= umbral else None, "max": round(mx, 3), "baja_mitad_min": fin,
                  "min_dist": round(min(s[k] for s in serie), 3) if k.startswith("d") else None}
    return out


def main(rapido=False):
    hot = spinup()
    claves = ["d8", "d9", "d11", "d33"] + list(LINKS)
    res = {"parametros": cuenca.DEF, "links": LINKS, "areas_ha": {}, "corridas": []}
    km = C.km_por_zona(); res["km_zona"] = km
    horas = [14] if rapido else HORAS_INICIO
    bases = {}
    for h in horas:
        t = time.time(); bases[h] = correr({}, h, hot[h], nombre="base_%02d" % h)
        print("base %02d h: %.0f s" % (h, time.time() - t), flush=True)
    variantes = [("base", None)]
    if not rapido:
        variantes += [("limpia", {"sedimento": 0.0}), ("embanque_40", {"sedimento": 0.40}), ("tres_horas", "3h")]
        variantes += [("rtk_rapido", {"rtk": [(0.020, 0.4, 1.2), (0.015, 2.5, 2.0), (0.010, 8.0, 2.0)]}),
                      ("rtk_lento", {"rtk": [(0.020, 1.25, 2.0), (0.015, 3.5, 2.5), (0.010, 10.0, 2.0)]}),
                      ("lujan_corto", {"lujan_km_troncal": 5.0}), ("lujan_largo", {"lujan_km_troncal": 11.0}),
                      ("rugoso", {"n": 0.015})]
    for vn, p in variantes:
        dur = 180 if p == "3h" else 60
        if p == "3h": p = None
        for h in horas:
            if vn != "base" and h != 14: continue
            base, hh = bases[h], hot
            if p and ("sedimento" in p):
                hh = spinup(p, vn); base = correr({}, h, hh[h], p=p, nombre="base_%s_%02d" % (vn, h))
            elif p and ("n" in p):
                base = correr({}, h, hot[h], p=p, nombre="base_%s_%02d" % (vn, h))
            for z in ZONAS:
                for P in LAMINAS:
                    if vn != "base" and (P != 15 or z not in ("LJM", "MAI", "GUA", "TODAS")): continue
                    ll = {zz: [(0, float(P) * 60 / dur), (dur, 0.0)] for zz in (["GUA", "MAI", "LUJ", "GCZ", "LJM"] if z == "TODAS" else [z])}
                    t = time.time()
                    s = correr(ll, h, hh[h], p=p, nombre="esc")
                    m = medir(s, base, claves)
                    res["corridas"].append({"variante": vn, "hora": h, "zona": z, "mm": P, "dur_min": dur, "medidas": m})
                    print("%-11s %02dh %-5s %2d mm: BR8 se nota %s pico %s sube %.2f m | Q_BR8 se nota %s pico %s +%.0f l/s (%.0f s)" % (
                        vn, h, z, P, m["d8"]["se_nota_min"], m["d8"]["pico_min"], m["d8"]["max"], m["Q_BR8"]["se_nota_min"],
                        m["Q_BR8"]["pico_min"], m["Q_BR8"]["max"], time.time() - t), flush=True)
                    json.dump(res, open(os.path.join(OUT, "demoras.json"), "w"), indent=1, default=str)
    print("listo", flush=True)


if __name__ == "__main__":
    main(rapido=len(sys.argv) > 1 and sys.argv[1] == "rapido")
