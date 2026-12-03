# -*- coding: utf-8 -*-
"""Tabla de respuesta lluvia → bocas (fase 1): para cada zona, hora de comienzo y lámina, cuánto sube el agua en cada
boca cada 15 minutos durante 30 horas, respecto del mismo día sin lluvia. Más la curva de tiempo seco de cada boca.
La app suma estas respuestas para cada miembro del pronóstico por conjuntos y cuenta en cuántos se llega al crítico.

Resultado: privado/modelo/respuesta.json (va a la base con privado/06b_modelo_datos.sql, no al repositorio).
Uso: python modelo/respuesta.py
"""
import json, os, sys, time
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca
from pyswmm import Simulation, Nodes

C = cuenca.Cuenca()
OUT = cuenca.SALIDA
HORAS = [2, 8, 14, 20]
ZONAS = ["GUA", "MAI", "LUJ", "GCZ", "LJM"]
LAMINAS = [5, 15, 30]
PASO = 15            # minutos
LARGO_H = 30
FECHA = "11/30/2026"


def spinup():
    hot = {h: os.path.join(OUT, "hot_resp_%02d.hsf" % h) for h in HORAS}
    base24 = {br: [None] * (24 * 60 // PASO) for br in cuenca.BOCAS}
    txt = C.armar({}, inicio="11/28/2026 00:00", horas=3 * 24)
    ruta = os.path.join(OUT, "resp_spinup.inp"); open(ruta, "w").write(txt)
    pend = dict(hot)
    with Simulation(ruta) as sim:
        N = Nodes(sim); bocas = {br: (N[n], prof) for br, (n, prof, crit) in cuenca.BOCAS.items()}
        sim.step_advance(300)
        crudo = {br: {} for br in bocas}
        for _ in sim:
            t = sim.current_time
            if t.day == 30 and t.minute == 0 and t.hour in pend: sim.save_hotstart(pend.pop(t.hour))
            if t.day == 30:     # tercer día: curva de tiempo seco ya estable (mediana de cada 15 min)
                k = (t.hour * 60 + t.minute) // PASO
                for br, (nd, prof) in bocas.items(): crudo[br].setdefault(k, []).append(prof - nd.depth)
    for br, d in crudo.items():
        for k, v in d.items(): base24[br][k] = round(sorted(v)[len(v) // 2], 3)
    return hot, base24


def serie(lluvia, h, hot, nombre):
    txt = C.armar(lluvia, None, inicio="%s %02d:00" % (FECHA, h), horas=LARGO_H, hotstart=hot)
    ruta = os.path.join(OUT, nombre + ".inp"); open(ruta, "w").write(txt)
    # Se lee cada 5 min y se guarda la mediana de cada 15 min: descarta un pico numérico suelto.
    crudo = {br: [] for br in cuenca.BOCAS}
    with Simulation(ruta) as sim:
        N = Nodes(sim); bocas = {br: (N[n], prof) for br, (n, prof, crit) in cuenca.BOCAS.items()}
        sim.step_advance(300)
        for _ in sim:
            for br, (nd, prof) in bocas.items(): crudo[br].append(prof - nd.depth)
    k = PASO // 5
    return {br: [sorted(v[i:i + k])[k // 2] for i in range(0, len(v) - k + 1, k)] for br, v in crudo.items()}


def main():
    t0 = time.time()
    hot, base24 = spinup()
    print("spinup %.0f s" % (time.time() - t0), flush=True)
    tabla = {"version": datetime.now().strftime("%Y-%m-%d %H:%M"), "paso_min": PASO, "largo_h": LARGO_H,
             "estado": "SIN CALIBRAR: R, T y K son supuestos; embanque 0,30 D (estado F)",
             "parametros": {k: v for k, v in cuenca.DEF.items() if k != "paso"},
             "zonas": {z: cuenca.NOMBRE_ZONA[z] for z in ZONAS},
             "horas": HORAS, "laminas": LAMINAS, "dur_min": 60,
             "bocas": {str(br): {"nodo": n, "prof": prof, "crit": crit} for br, (n, prof, crit) in cuenca.BOCAS.items()},
             "seco": {str(br): v for br, v in base24.items()}, "resp": {}}
    for h in HORAS:
        base = serie({}, h, hot[h], "resp_base")
        for z in ZONAS:
            for P in LAMINAS:
                t = time.time()
                s = serie({z: [(0, float(P)), (60, 0.0)]}, h, hot[h], "resp_esc")
                # sube = distancia sin lluvia − distancia con lluvia (positivo: el agua está más alta)
                d = {str(br): [round(b - x, 3) for b, x in zip(base[br], s[br])] for br in cuenca.BOCAS}
                tabla["resp"].setdefault(z, {}).setdefault(str(h), {})[str(P)] = d
                print("%02dh %s %2d mm: BR8 sube máx %.2f m (%.0f s)" % (h, z, P, max(d["8"]), time.time() - t), flush=True)
                json.dump(tabla, open(os.path.join(OUT, "respuesta.json"), "w"), separators=(",", ":"))
    print("listo en %.0f min" % ((time.time() - t0) / 60), flush=True)


if __name__ == "__main__":
    main()
