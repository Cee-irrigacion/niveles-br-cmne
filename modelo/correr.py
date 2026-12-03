# -*- coding: utf-8 -*-
"""Corre el modelo de cuenca con pyswmm y devuelve, cada 5 minutos, el nivel en las bocas (distancia tapa → agua, m),
el caudal en puntos de control y el volumen desbordado."""
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cuenca
from pyswmm import Simulation, Nodes, Links, SystemStats

CONTROL_LINKS = {"colectora_BR8": "C21421", "rama_Lujan_Maipu": None, "llegada_Paramillo": "C30794"}


def correr(C, lluvia, p=None, inicio="12/01/2026 00:00", horas=30, hotstart=None, guardar_hot=None, nombre="corrida", cada_min=5, extra_nodos=()):
    txt = C.armar(lluvia, p, inicio=inicio, horas=horas, hotstart=hotstart, guardar_hot=guardar_hot)
    ruta = os.path.join(cuenca.SALIDA, nombre + ".inp")
    open(ruta, "w").write(txt)
    filas = []; t = time.time()
    with Simulation(ruta) as sim:
        N = Nodes(sim); Lk = Links(sim)
        bocas = {br: (N[n], prof) for br, (n, prof, crit) in cuenca.BOCAS.items()}
        extra = {n: N[n] for n in extra_nodos}
        rama = Lk[C.rama_link()] if hasattr(C, "rama_link") else None
        lk = {k: Lk[v] for k, v in CONTROL_LINKS.items() if v}
        sim.step_advance(cada_min * 60)
        for _ in sim:
            f = {"t": sim.current_time}
            for br, (nd, prof) in bocas.items():
                f["d%d" % br] = round(prof - nd.depth, 3)     # distancia tapa → agua (como la mide AySAM)
            for k, l in lk.items(): f[k] = round(l.flow, 1)
            if rama: f["rama_Lujan_Maipu"] = round(rama.flow, 1)
            for n, nd in extra.items(): f["h_" + n] = round(nd.depth, 3)
            filas.append(f)
        st = SystemStats(sim)
        res = {"filas": filas, "seg": round(time.time() - t, 1), "flooding_m3": None,
               "error_continuidad": sim.flow_routing_error}
        try: res["rutas"] = st.routing_stats
        except Exception: pass
    return res
