# -*- coding: utf-8 -*-
"""Contraste con lo medido (30/11 al 02/12/2026): corre el modelo de cuenca con la lluvia que dieron los modelos del
tiempo para esos días (Open-Meteo, pronóstico histórico) y compara con las rondas de AySAM.
No es una calibración: la lluvia de los modelos no es lluvia medida. Sirve para ver si el orden de magnitud y los
tiempos son razonables. Resultado: privado/modelo/contraste.json
"""
import json, os, re, sys, time, urllib.request
from datetime import datetime, timedelta
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca
from pyswmm import Simulation, Nodes

C = cuenca.Cuenca()
OUT = cuenca.SALIDA
PUNTOS = {"GUA": (-32.89, -68.74), "MAI": (-32.95, -68.81), "GCZ": (-32.95, -68.81), "LUJ": (-33.02, -68.87), "LJM": (-33.02, -68.87)}
FUENTES = ["best_match", "ecmwf_ifs025", "gfs_seamless", "icon_seamless"]
INICIO = datetime(2026, 11, 28, 0, 0)       # hora de Mendoza
FIN = datetime(2026, 12, 3, 0, 0)


def lluvias():
    pts = sorted(set(PUNTOS.values()))
    q = "latitude=%s&longitude=%s&hourly=precipitation&models=%s&start_date=2026-11-28&end_date=2026-12-02&timezone=America%%2FArgentina%%2FMendoza" % (
        ",".join(str(p[0]) for p in pts), ",".join(str(p[1]) for p in pts), ",".join(FUENTES))
    r = urllib.request.urlopen(urllib.request.Request("https://historical-forecast-api.open-meteo.com/v1/forecast?" + q, headers={"User-Agent": "niveles-br-cmne"}), timeout=60)
    j = json.loads(r.read().decode()); j = j if isinstance(j, list) else [j]
    out = {}
    for f in FUENTES:
        out[f] = {}
        for z, p in PUNTOS.items():
            d = j[pts.index(p)]["hourly"]
            serie = []
            for t, v in zip(d["time"], d["precipitation_" + f]):
                tt = datetime.strptime(t, "%Y-%m-%dT%H:%M")
                mi = int((tt - INICIO).total_seconds() // 60)
                if v and v > 0: serie.append((mi, float(v)))         # mm en esa hora = mm/h
                elif serie and serie[-1][1] != 0: serie.append((mi, 0.0))
            out[f][z] = serie or [(0, 0.0)]
    return out


def medido():
    import subprocess
    js = r'''
const fs=require("fs"); global.window={}; const src=fs.readFileSync("src/semilla.js","utf8");
const m=src.match(/const RONDAS = (\[[\s\S]*?\n  \]);/); const R=eval(m[1]);
console.log(JSON.stringify(R));'''
    r = json.loads(subprocess.check_output(["node", "-e", js], cwd=cuenca.RAIZ).decode())
    filas = [(f + " " + h, {int(k): float(x) for k, x in v.items()}) for f, h, v in r]
    # rondas del 02/12 (mensajes del grupo)
    txt = open(os.path.join(cuenca.RAIZ, "pruebas", "mensajes_0212.txt"), encoding="utf-8").read() if os.path.exists(os.path.join(cuenca.RAIZ, "pruebas", "mensajes_0212.txt")) else ""
    for bloque in re.split(r"Fecha 02/12/2026", txt)[1:]:
        h = re.search(r"(\d{1,2}):(\d{2})h", bloque)
        if not h: continue
        v = {int(br): float(x.replace(",", ".")) for br, x in re.findall(r"BR0?(\d+) [Nn]ivel líquido (\d+,\d+)", bloque)}
        if v: filas.append(("2026-12-02 %02d:%s" % (int(h.group(1)), h.group(2)), v))
    return sorted([(datetime.strptime(t, "%Y-%m-%d %H:%M"), v) for t, v in filas], key=lambda x: x[0])


def correr(ll, nombre):
    txt = C.armar(ll, None, inicio=INICIO.strftime("%m/%d/%Y %H:%M"), horas=int((FIN - INICIO).total_seconds() // 3600))
    ruta = os.path.join(OUT, nombre + ".inp"); open(ruta, "w").write(txt)
    s = []
    with Simulation(ruta) as sim:
        N = Nodes(sim); bocas = {br: (N[n], prof) for br, (n, prof, crit) in cuenca.BOCAS.items()}
        sim.step_advance(600)
        for _ in sim:
            s.append((sim.current_time, {br: round(prof - nd.depth, 3) for br, (nd, prof) in bocas.items()}))
    return s


def main():
    med = medido(); ll = lluvias()
    res = {"medido": [(t.strftime("%Y-%m-%d %H:%M"), v) for t, v in med], "corridas": {}}
    for f in ["seco"] + FUENTES:
        t0 = time.time()
        s = correr({} if f == "seco" else ll[f], "contraste")
        tot = {z: round(sum(v for m, v in ll[f][z]), 1) for z in ("GUA", "MAI", "LUJ")} if f != "seco" else {}
        filas = []
        for t, v in med:
            m = min(s, key=lambda x: abs((x[0] - t).total_seconds()))[1]
            filas.append({"t": t.strftime("%d/%m %H:%M"), "medido": v, "modelo": {str(k): m[k] for k in v if k in m}})
        res["corridas"][f] = {"lluvia_total_mm": tot, "filas": filas, "serie": [(t.strftime("%Y-%m-%d %H:%M"), v) for t, v in s[::3]]}
        print("%-13s lluvia %s (%.0f s)" % (f, tot, time.time() - t0), flush=True)
        for r in filas: print("   %s  BR8 medido %.2f modelo %.2f | BR33 medido %s modelo %s" % (r["t"], r["medido"].get(8, float("nan")), r["modelo"].get("8", float("nan")), r["medido"].get(33), r["modelo"].get("33")), flush=True)
        json.dump(res, open(os.path.join(OUT, "contraste.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
