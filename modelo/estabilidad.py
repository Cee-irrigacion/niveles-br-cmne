# -*- coding: utf-8 -*-
"""Prueba de estabilidad numérica: misma lluvia, tres configuraciones de cálculo. Mide el salto máximo entre muestras
de 5 minutos (un salto de metros en 5 min es numérico, no físico) y cuánto sube la BR 8."""
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca
from pyswmm import Simulation, Nodes

C = cuenca.Cuenca()
CONF = {"actual": "", "slot": "SURCHARGE_METHOD SLOT", "paso2": "ROUTING_STEP 0:00:02\nLENGTHENING_STEP 5\nINERTIAL_DAMPING FULL"}


def run(ll, extra, nom):
    txt = C.armar(ll, None, inicio="11/29/2026 03:00", horas=54)
    if extra:
        for l in extra.splitlines():
            k = l.split()[0]
            txt = "\n".join(x for x in txt.split("\n") if not x.startswith(k + " "))
            txt = txt.replace("[OPTIONS]\n", "[OPTIONS]\n" + l + "\n", 1)
    open(os.path.join(cuenca.SALIDA, nom + ".inp"), "w").write(txt)
    out = []
    with Simulation(os.path.join(cuenca.SALIDA, nom + ".inp")) as sim:
        N = Nodes(sim); sim.step_advance(300)
        for _ in sim: out.append([cuenca.BOCAS[b][1] - N[cuenca.BOCAS[b][0]].depth for b in (8, 33)])
    return out[24 * 12:]          # sólo después del primer día


for nombre, extra in CONF.items():
    for zona in ["LUJ", "GUA"]:
        t = time.time()
        a = run({}, extra, "est_a_" + nombre); b = run({zona: [(1440, 30.0), (1500, 0.0)]}, extra, "est_b_" + nombre)
        salto = lambda s: max(abs(s[i][0] - s[i - 1][0]) for i in range(1, len(s)))
        d = [x[0] - y[0] for x, y in zip(a, b)]
        print("%-7s %s 30 mm a las 03 h: salto máx en 5 min base %.2f m, con lluvia %.2f m | BR8 sube máx %.2f m (a los %d min) | %.0f s" % (
            nombre, zona, salto(a), salto(b), max(d), d.index(max(d)) * 5, time.time() - t), flush=True)
