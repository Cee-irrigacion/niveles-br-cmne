# -*- coding: utf-8 -*-
"""
Modelo hidráulico de TODA la cuenca que llega a la Colectora Máxima Noreste (fase 1 del modelo lluvia → bocas).

Qué agrega al modelo del corredor de Cloaca Máxima Digital (swmm_corredor.py, 86 tramos):
  - Las ramas que desaguan a la colectora (≈2.000 tramos de Guaymallén, Maipú, Luján y Godoy Cruz), ruteadas con onda
    dinámica. En el corredor, la lluvia de una rama entra de golpe en el nodo donde la rama se junta (k·Δlu): el
    tiempo de viaje por la rama era cero.
  - La red municipal de Luján, que no está dibujada: se representa con colectores equivalentes hasta sus 4 puntos de
    vuelco (DEC-25), con caudal seco medido y área de aporte proporcional a su población equivalente.
  - La lluvia entra a la cloaca como RDII (método RTK de EPA SWMM: tres hidrogramas unitarios triangulares,
    rápido / medio / lento), con un pluviómetro por zona: se puede hacer llover en una sola zona.

Fuentes (sólo lectura): Cloaca Máxima Digital → app/datos_red.js (red), datos/informe_desbordes/resultados.json
(cadena de la colectora), swmm/corredor_noreste_1_sin_lluvia_tormenta.inp (cotas de intradós de AySAM del corredor).
Lo que se escribe va a privado/modelo/ (tiene geometría de AySAM: no va al repositorio público).
"""
import io, json, math, os, re
from collections import defaultdict

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Carpeta de Cloaca Máxima Digital (sólo se lee). Si no está en esta PC, se usa la copia de los tres archivos que
# hacen falta en privado/insumos_cmd/ (viene en el paquete para seguir en otra PC).
CMD = os.environ.get("CMD", "C:/Users/cesar.fernandez/cloaca-maxima-digital")
if not os.path.exists(os.path.join(CMD, "app", "datos_red.js")):
    CMD = os.path.join(RAIZ, "privado", "insumos_cmd")
SALIDA = os.path.join(RAIZ, "privado", "modelo")



def _bocas():
    """Bocas monitoreadas → (nodo del corredor más cercano, profundidad tapa → intradós de AySAM, nivel crítico).
    Salen de datos/datos_base.json (privado) y de las coordenadas de los nodos del corredor."""
    base = json.load(io.open(os.path.join(RAIZ, "datos", "datos_base.json"), encoding="utf-8"))
    txt = io.open(os.path.join(CMD, "swmm", "corredor_noreste_1_sin_lluvia_tormenta.inp"), encoding="utf-8").read()
    co = [l.split() for l in txt.split("[COORDINATES]")[1].splitlines() if l.startswith("J")]
    out = {}
    for b in base["bocas"]:
        if not b.get("mon"): continue
        n = min(co, key=lambda r: (float(r[1]) - b["lon"]) ** 2 * 0.7 + (float(r[2]) - b["lat"]) ** 2)
        out[b["br"]] = (n[0], b["prof"], b["crit"])
    return out


BOCAS = _bocas()

# Forma del día del simulador (swmm_corredor.PERFIL), sobre la parte doméstica del caudal
PERFIL = [0.55, 0.45, 0.38, 0.35, 0.36, 0.45, 0.70, 1.05, 1.30, 1.40, 1.45, 1.50, 1.50, 1.42, 1.25, 1.10, 1.05, 1.10, 1.22, 1.30, 1.28, 1.15, 0.95, 0.72]

ZONAS = {"Guaymallen": "GUA", "Las Heras": "GUA", "Capital": "GUA", "Maipu": "MAI", "Lujan de Cuyo": "LUJ", "Godoy Cruz": "GCZ"}
NOMBRE_ZONA = {"GUA": "Guaymallén", "MAI": "Maipú", "LUJ": "Luján (Chacras y La Puntilla)", "LJM": "Luján municipal", "GCZ": "Godoy Cruz"}

# Parámetros por defecto (todos se pueden cambiar en cada corrida). Ver la justificación en modelo/LEEME.md.
DEF = {
    "ha_km": 11.0,            # área que aporta por km de caño (media manzana a cada lado: ~110 m)
    # RTK: fracción de la lluvia que entra (R), tiempo al pico (T, h), relación bajada/subida (K)
    "rtk": [(0.020, 0.75, 1.5), (0.015, 2.5, 2.0), (0.010, 8.0, 2.0)],
    "n": None,                # None = rugosidad por material y estado; un número la fija para toda la red
    "lujan_km_troncal": 8.0,  # largo del colector equivalente de Luján municipal hasta cada punto de vuelco
    "lujan_diam": 0.60,
    "lujan_cota": 952.0,      # terreno en el centro de Luján ciudad (Open-Meteo elevation, SRTM 90 m)
    "lujan_hab": 110769,      # población equivalente de Luján municipal (DEC-25, 256,41 l/s medidos)
    "aponded": 1000.0,        # m² de encharcamiento por boca: lo que desborda vuelve cuando baja
    "paso": 2,                # s de ruteo (con 5 s el tramo en carga daba saltos numéricos de 0,45 m: estabilidad.py)
    "sedimento": 0.30,        # embanque en la colectora (fracción de D); el corredor usa 0,30 (F) y 0,50 (G)
    "emb_tramos": (13, 52),   # tramos de la cadena con embanque: de Severo del Castillo a Reconquista (como el corredor)
    "emb_abajo": 0.0,         # embanque (fracción de D) desde el fin de emb_tramos hasta El Paramillo; 0 = limpio
    "perfil_br33": False,     # True: fondos parejos de BR 33 (J46) a BR 37 (J51), como el perfil de AySAM del 23/10/2026
}


def leer_red():
    s = io.open(os.path.join(CMD, "app", "datos_red.js"), encoding="utf-8").read().strip()
    return json.loads(s[len("window.RED="):].rstrip(";"))


def secciones(txt):
    out, cur = {}, None
    for l in txt.splitlines():
        m = re.match(r"^\[(\w+)\]", l)
        if m: cur = m.group(1); out[cur] = []; continue
        if cur and l.strip() and not l.lstrip().startswith(";"): out[cur].append(l.split(";")[0].split())
    return out


def rugosidad(t):
    m, e = (t.get("m") or "").upper(), (t.get("e") or "").upper()
    if "PVC" in m or "PRFV" in m: base = 0.011
    elif "ASBESTO" in m: base = 0.012
    else: base = 0.013
    return base + {"REGULAR": 0.001, "MALO": 0.002}.get(e, 0.0)


class Cuenca:
    def __init__(self):
        R = leer_red(); self.meta = R["meta"]; T = self.T = R["tramos"]
        self.pos = {t["id"]: i for i, t in enumerate(T)}
        res = json.load(io.open(os.path.join(CMD, "datos", "informe_desbordes", "resultados.json"), encoding="utf-8"))
        self.cadena = res["perfil"]["tramos"]
        self.en_cadena = {self.pos[x]: j for j, x in enumerate(self.cadena)}
        cor = secciones(io.open(os.path.join(CMD, "swmm", "corredor_noreste_1_sin_lluvia_tormenta.inp"), encoding="utf-8").read())
        self.cor = cor
        self.arriba = defaultdict(list)
        for i, t in enumerate(T):
            if t.get("nx", -1) >= 0: self.arriba[t["nx"]].append(i)
        # cuenca hasta el último tramo de la cadena (El Paramillo)
        fin = self.pos[self.cadena[-1]]; vis, pila = set(), [fin]
        while pila:
            x = pila.pop()
            if x in vis: continue
            vis.add(x); pila.extend(self.arriba[x])
        self.U = vis
        self.ramas = [i for i in vis if i not in self.en_cadena]
        self.dom = self.meta["dotacion"] * self.meta["retorno"] / 86400.0  # l/s por habitante
        self._geometria()

    def nodo(self, i):
        return "J%02d" % self.en_cadena[i] if i in self.en_cadena else "B%d" % self.T[i]["id"]

    def _geometria(self):
        T, cor = self.T, self.cor
        self.inv = {r[0]: float(r[1]) for r in cor["JUNCTIONS"]}
        self.inv.update({r[0]: float(r[1]) for r in cor["OUTFALLS"]})
        self.maxd = {r[0]: float(r[2]) for r in cor["JUNCTIONS"]}
        self.coord = {r[0]: (float(r[1]), float(r[2])) for r in cor["COORDINATES"]}
        self.conductos, self.ajustes = [], 0
        # ramas: de la colectora hacia arriba (cada tramo después del que recibe su agua)
        orden, cola = [], [i for i in self.en_cadena]
        vistos = set(cola)
        while cola:
            x = cola.pop(0)
            for y in self.arriba[x]:
                if y in vistos or y not in self.U: continue
                vistos.add(y); orden.append(y); cola.append(y)
        # Cotas: intradós de AySAM o del modelo (za) si cierra con el terreno; si no, terreno − tapada − diámetro.
        # (hay datos con 100 m de error que, encadenados, levantaban ramas enteras). Se recorre de la colectora hacia
        # arriba: si un caño quedaría a contrapendiente se levanta su entrada lo justo (y eso se arrastra hacia arriba).
        self.descartadas = 0; self.agrandados = []; self.contrapendiente = 0
        DIAM = [0.16, 0.2, 0.25, 0.315, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.4, 1.6]
        for i in orden:
            t = T[i]; nd = self.nodo(t["nx"]) if t["nx"] in self.en_cadena else "B%d" % T[t["nx"]]["id"]
            invd = self.inv[nd]; L = max(float(t["l"]), 1.0); pe = max(float(t.get("pe") or 0), 0.0005)
            D = t["d"] / 1000.0; suelo = float(t.get("ci") or 0) or None
            est = suelo - (t.get("tp") or 1.8) - D if suelo else None
            za, zb = t.get("za"), t.get("zb")
            ok = za is not None and (est is None or -3.0 < est - za < 10.0)
            if za is not None and not ok: self.descartadas += 1
            ent = za if ok else (est if est is not None else invd + pe * L)
            sal = zb if (ok and zb is not None and abs(zb - (ent - pe * L)) < 3.0) else ent - pe * L
            if sal < invd: sal = invd
            levantado = False
            if ent < sal + 0.0002 * L:
                # El terreno (SRTM) dice que el caño sube, pero una cloaca a gravedad baja siempre: se levanta la entrada
                # y se supone el caño más profundo que lo que da el terreno (error del DEM o del sentido del dato).
                if sal + 0.0002 * L - ent > 3.0: self.contrapendiente += 1
                ent = sal + 0.0002 * L; self.ajustes += 1; levantado = True
            # La red real no desborda todos los días en seco: si el caño no lleva el pico seco del dato, se agranda
            # al diámetro comercial que lo lleve al 85 % (el dato de diámetro o de población no cierra).
            n_ = rugosidad(t); S = max((ent - sal) / L, 0.0005)
            cap = lambda d: (1.0 / n_) * (math.pi * d * d / 4) * (d / 4) ** (2.0 / 3) * math.sqrt(S) * 1000.0
            if cap(D) * 0.85 < t.get("qp", 0):
                D2 = next((d for d in DIAM if d >= D and cap(d) * 0.85 >= t["qp"]), DIAM[-1]); self.agrandados.append((t["id"], D, D2)); D = D2
            n = "B%d" % t["id"]; self.inv[n] = ent
            self.maxd[n] = max((suelo - ent) if suelo else 2.5, D + (1.5 if levantado else 0.3))
            c = t["c"][0]; self.coord[n] = (c[0], c[1])
            self.conductos.append(("C%d" % t["id"], n, nd, L, rugosidad(t), ent, sal, D, i))

    # caudal seco propio de cada nodo: media y parte doméstica (la que sigue la forma del día)
    def caudal_seco(self, p):
        T, loc = self.T, {}
        pvl = {a["tramo"]: a["q_ls"] for a in self.meta.get("aportes", []) if a.get("id") == "DEC-25"}
        for i in self.U:
            t = T[i]; hijos = [k for k in self.arriba[i] if k in self.U]
            q = t["qm"] - sum(T[k]["qm"] for k in hijos)
            qd = self.dom * (t["pu"] - sum(T[k]["pu"] for k in hijos))
            q -= pvl.get(t["id"], 0.0)     # lo de Luján municipal entra por su colector equivalente
            q = max(q, 0.0); qd = min(max(qd, 0.0), q)
            loc[self.nodo(i)] = (q - qd, qd)
        return loc, pvl

    def km_por_zona(self):
        km = defaultdict(float)
        for i in self.U: km[ZONAS.get(self.T[i]["dp"], "GUA")] += self.T[i]["l"] / 1000.0
        return dict(km)

    def armar(self, lluvia, p=None, inicio="12/01/2026 00:00", horas=30, hotstart=None, guardar_hot=None, reporte_min=5):
        """lluvia: {zona: [(minuto desde el inicio, mm/h), ...]} (escalones de 5 min). Devuelve el texto del .inp."""
        p = dict(DEF, **(p or {}))
        T = self.T; w = []; W = w.append
        # Perfil de AySAM (BR 33 a BR 40, 23/10/2026): entre BR 33 y BR 37 los fondos bajan parejo. En la capa, las
        # bocas selladas BR 34–36 tienen cotas que no cierran (escalón de 0,33 m a la salida de BR 33, un tramo a
        # contrapendiente y uno de 2 m con la entrada más alta que el nodo). Con perfil_br33 se reparten lineales.
        inv_cor = {r[0]: float(r[1]) for r in self.cor["JUNCTIONS"]}
        cond_cor = [list(r) for r in self.cor["CONDUITS"]]
        if p.get("perfil_br33"):
            tramo = [r for r in cond_cor if r[1] in ("J46", "J47", "J48", "J49", "J50")]
            largo = sum(float(r[3]) for r in tramo); z0, z1 = inv_cor["J46"], inv_cor["J51"]; acum = 0.0
            for r in sorted(tramo, key=lambda r: int(r[1][1:])):
                za = z0 + (z1 - z0) * acum / largo; acum += float(r[3]); zb = z0 + (z1 - z0) * acum / largo
                r[5], r[6] = "%.3f" % za, "%.3f" % zb
                if r[1] != "J46": self.inv[r[1]] = za
        else:
            for n in ("J47", "J48", "J49", "J50"): self.inv[n] = inv_cor[n]
        fecha, hora = inicio.split()
        fin_min = int(hora[:2]) * 60 + int(hora[3:]) + horas * 60
        from datetime import datetime, timedelta
        t0 = datetime.strptime(inicio, "%m/%d/%Y %H:%M"); t1 = t0 + timedelta(hours=horas)
        W("[TITLE]\nCuenca de la Colectora Maxima Noreste (fase 1, modelo lluvia -> bocas)\n")
        W("[OPTIONS]")
        for k, v in [("FLOW_UNITS", "LPS"), ("INFILTRATION", "HORTON"), ("FLOW_ROUTING", "DYNWAVE"), ("LINK_OFFSETS", "ELEVATION"),
                     ("START_DATE", t0.strftime("%m/%d/%Y")), ("START_TIME", t0.strftime("%H:%M:%S")),
                     ("REPORT_START_DATE", t0.strftime("%m/%d/%Y")), ("REPORT_START_TIME", t0.strftime("%H:%M:%S")),
                     ("END_DATE", t1.strftime("%m/%d/%Y")), ("END_TIME", t1.strftime("%H:%M:%S")),
                     ("REPORT_STEP", "00:%02d:00" % reporte_min), ("WET_STEP", "00:05:00"), ("DRY_STEP", "00:05:00"),
                     ("ROUTING_STEP", "0:00:%02d" % p["paso"]), ("LENGTHENING_STEP", "5"), ("VARIABLE_STEP", "0.75"),
                     ("MINIMUM_STEP", "0.5"), ("INERTIAL_DAMPING", "FULL"), ("NORMAL_FLOW_LIMITED", "BOTH"),
                     ("MIN_SURFAREA", "1.167"), ("MAX_TRIALS", "8"), ("HEAD_TOLERANCE", "0.0015"), ("ALLOW_PONDING", "YES"),
                     ("SKIP_STEADY_STATE", "NO"), ("THREADS", "4"), ("IGNORE_RAINFALL", "NO")]:
            W("%-22s %s" % (k, v))
        W("")
        if hotstart or guardar_hot:
            W("[FILES]")
            if hotstart: W('USE HOTSTART "%s"' % hotstart)
            if guardar_hot: W('SAVE HOTSTART "%s"' % guardar_hot)
            W("")
        zonas = ["GUA", "MAI", "LUJ", "GCZ", "LJM"]
        W("[RAINGAGES]")
        for z in zonas: W("G_%s INTENSITY 0:05 1.0 TIMESERIES LL_%s" % (z, z))
        W("")
        # ---- nodos
        loc, pvl = self.caudal_seco(p)
        W("[JUNCTIONS]")
        for n in sorted(self.inv):
            if n == "J86": continue
            W("%-14s %.3f %.3f 0 0 %.1f" % (n, self.inv[n], self.maxd[n], p["aponded"]))
        # colectores equivalentes de Luján municipal: un tronco por punto de vuelco, en NV tramos rectos
        # (terreno e intradós lineales desde el centro de Luján ciudad hasta el punto de vuelco, tapada 2 m)
        NV = 8; virt = []; self.vir_c = []
        for tid, q in pvl.items():
            i = self.pos[tid]; dest = self.nodo(i); suelo_d = float(T[i].get("ci") or self.inv[dest] + 2)
            L = p["lujan_km_troncal"] * 1000.0 / NV
            inv_top = p["lujan_cota"] - 2.0 - p["lujan_diam"]; inv_fin = self.inv[dest] + 0.05
            for s_ in range(NV):
                f0, f1 = s_ / NV, (s_ + 1) / NV
                inv = inv_top + (inv_fin - inv_top) * f0; inv1 = inv_top + (inv_fin - inv_top) * f1
                suelo = p["lujan_cota"] + (suelo_d - p["lujan_cota"]) * f0
                n = "V%d_%d" % (tid, s_); virt.append((n, inv, max(suelo - inv, p["lujan_diam"] + 0.5), tid, s_))
                ab = "V%d_%d" % (tid, s_ + 1) if s_ + 1 < NV else dest
                self.vir_c.append(("CV%d_%d" % (tid, s_), n, ab, L, 0.013, inv, inv1))
        self.virt = virt
        for n, inv, md, _, _ in virt: W("%-14s %.3f %.3f 0 0 %.1f" % (n, inv, md, p["aponded"]))
        W("\n[OUTFALLS]\nJ86 %.3f FREE NO\n" % self.inv["J86"])
        W("[CONDUITS]")
        for r in cond_cor: W("%s %s %s %s %s %s %s 0 0" % (r[0], r[1], r[2], r[3], p["n"] or r[4], r[5], r[6]))
        for (c, a, b, L, n, e, s, d, i) in self.conductos: W("%s %s %s %.1f %.4f %.3f %.3f 0 0" % (c, a, b, L, p["n"] or n, e, s))
        vir_c = self.vir_c
        for c in vir_c: W("%s %s %s %.1f %.4f %.3f %.3f 0 0" % c)
        W("\n[XSECTIONS]")
        # Embanque declarado en la colectora (de Severo del Castillo a Reconquista, cadena 13 a 52, como en el corredor):
        # altura de sedimento como fracción del diámetro (0,30 D = 25 % del área; 0,50 D = 50 %)
        d0, d1 = p["emb_tramos"]
        emb = {"C%d" % x: p["sedimento"] for x in self.cadena[d0:d1]} if p.get("sedimento") else {}
        if p.get("emb_abajo"): emb.update({"C%d" % x: p["emb_abajo"] for x in self.cadena[d1:]})
        for r in self.cor["XSECTIONS"]:
            if r[0] in emb: W("%s FILLED_CIRCULAR %s %.3f 0 0 1" % (r[0], r[2], float(r[2]) * emb[r[0]]))
            else: W(" ".join(r))
        for (c, a, b, L, n, e, s, d, i) in self.conductos: W("%s CIRCULAR %.3f 0 0 0 1" % (c, d))
        for c in vir_c: W("%s CIRCULAR %.3f 0 0 0 1" % (c[0], p["lujan_diam"]))
        # ---- caudal seco: base constante + doméstico con la forma del día
        W("\n[PATTERNS]")
        m = sum(PERFIL) / 24.0; pd = [v / m for v in PERFIL]
        W("DIA HOURLY " + " ".join("%.4f" % v for v in pd))
        W("\n[INFLOWS]")
        for n, (base, qd) in loc.items():
            if base > 0.01: W('%s FLOW "" FLOW 1.0 1.0 %.3f' % (n, base))
        for n, inv, md, tid, s in virt:
            W('%s FLOW "" FLOW 1.0 1.0 %.3f' % (n, pvl[tid] * 0.25 / NV))   # 25 % de base (infiltración, comercio)
        W("\n[DWF]")
        for n, (base, qd) in loc.items():
            if qd > 0.01: W('%s FLOW %.3f "DIA"' % (n, qd))
        for n, inv, md, tid, s in virt: W('%s FLOW %.3f "DIA"' % (n, pvl[tid] * 0.75 / NV))
        # ---- lluvia → cloaca (RDII)
        W("\n[HYDROGRAPHS]")
        for z in zonas:
            W("UH_%s G_%s" % (z, z))
            for nom, (R, Tp, K) in zip(("SHORT", "MEDIUM", "LONG"), p["rtk"]): W("UH_%s ALL %s %.4f %.3f %.3f 0 0 0" % (z, nom, R, Tp, K))
        W("\n[RDII]")
        area = defaultdict(float)
        for i in self.U:
            t = T[i]; area[(self.nodo(i), ZONAS.get(t["dp"], "GUA"))] += t["l"] / 1000.0 * p["ha_km"]
        for (n, z), a in area.items():
            if a > 0.01: W("%s UH_%s %.3f" % (n, z, a))
        # Luján municipal: km equivalentes = población / (habitantes por km de la red dibujada)
        hab_km = self.hab_por_km()
        a_lj = p["lujan_hab"] / hab_km * p["ha_km"]
        for n, inv, md, tid, s in virt: W("%s UH_LJM %.3f" % (n, a_lj / len(virt)))
        self.area_lujan_mun = a_lj
        W("\n[TIMESERIES]")
        for z in zonas:
            # SWMM toma cada dato del pluviómetro como la intensidad de UN intervalo (5 min): se escribe uno por intervalo
            serie = sorted(lluvia.get(z) or [(0, 0.0)])
            fin_ll = max(m for m, v in serie)
            for mi in range(0, fin_ll + 5, 5):
                v = [vv for m, vv in serie if m <= mi][-1] if any(m <= mi for m, vv in serie) else 0.0
                W("LL_%s %d:%02d %.3f" % (z, mi // 60, mi % 60, v))
            W("LL_%s %d:%02d 0" % (z, (horas + 1), 0))
        W("\n[REPORT]\nINPUT NO\nCONTROLS NO\nNODES NONE\nLINKS NONE\n")
        W("[COORDINATES]")
        for n, (x, y) in self.coord.items():
            if n in self.inv or n == "J86": W("%s %.6f %.6f" % (n, x, y))
        return "\n".join(w) + "\n"

    def hab_por_km(self):
        fin = self.pos[self.cadena[-1]]
        return self.T[fin]["pu"] / (sum(self.T[i]["l"] for i in self.U) / 1000.0)
