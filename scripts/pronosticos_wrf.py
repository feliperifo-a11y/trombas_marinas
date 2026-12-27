#!/usr/bin/env python3
"""Pronóstico escrito de diez bahías desde el WRF propio, con el vocabulario y el orden de los pronósticos de bahía
del Servicio Meteorológico de la Armada (pestaña Pronósticos de trombasmarinas.cl).

    python3 pronosticos_wrf.py ~/wrf/corridas/2026122700 salida.json [--ww3 CARPETA_O_URL] [--swan ARCHIVO_O_URL]

NO es un producto oficial. La redacción es determinista: cada frase sale de un número del modelo con una regla
escrita aquí; no interviene ninguna IA. Cubre las bahías del Centro Meteorológico de Talcahuano, de Constitución a
Corral, en períodos de 12 h (08-20 y 20-08 hora local) dentro de las 48 h de la corrida.

Salidas del WRF que usa: U10, V10, WSPD10MAX y UST (viento y racha), PSFC, T2 y Q2 (presión, temperatura), RAINC y
RAINNC (lluvia), CLDFRA (nubosidad por capas), QCLOUD, QRAIN, QSNOW y QICE del primer nivel (visibilidad) y T, U, V
en 850 hPa (situación sinóptica). Viento, nubes, lluvia y visibilidad son de la celda de mar más cercana a la bahía;
la situación sinóptica mira además el mar a menos de 90 km.

Métodos
  Racha: U10 + 7,71·u* (ráfaga turbulenta del IFS), igual que extraer_bahias.py. El texto la menciona si supera el tope
    del viento sostenido en 5 kt o más y, por convención de redacción, la escribe al menos 10 kt sobre ese tope. La tabla
    de evolución conserva el valor calculado.
  Visibilidad: extinción de Stoelinga y Warner (1999), J. Appl. Meteor., 38, 385-403. Solo agua y hielo del modelo:
    no ve bruma ni humo. Se informa 10 km como máximo, como en los pronósticos oficiales.
  Mar en área oceánica: el WRF no calcula olas. Se usa GFS-Wave (WAVEWATCH III, NOAA) que publica MeteoIA.
  Mar en bahía: SWAN de MeteoIA (piloto en validación), todas menos Corral. Como el SWAN corre
    después del WRF, normalmente es el del ciclo anterior. Donde no hay dato se omite.
Requiere numpy y netCDF4.
"""
import argparse
import glob
import json
import math
import os
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
from netCDF4 import Dataset

VERSION = 1
KT = 1.94384
G = 9.81
UTC = timezone.utc
CL = ZoneInfo("America/Santiago")
BORDE = {2: 10, 4: 6}
AVISO = "PRONOSTICO EXPERIMENTAL DEL MODELO WRF. NO ES UN PRODUCTO OFICIAL NI CONSTITUYE AVISO."
# Posiciones que ya usa MeteoIA para estas bahías (scripts/pronosticos.py y extraer_bahias.py).
BAHIAS = [("Constitución", -35.330, -72.420), ("Lirquén", -36.710, -72.975), ("Talcahuano", -36.715, -73.110),
          ("San Vicente", -36.735, -73.145), ("Coronel", -37.030, -73.160), ("Lota", -37.090, -73.160),
          ("Lebu", -37.605, -73.660), ("Puerto Saavedra", -38.785, -73.400), ("Mehuín", -39.430, -73.220),
          ("Corral", -39.870, -73.430)]
R16 = ["NORTE", "N/NE", "NORESTE", "E/NE", "ESTE", "E/SE", "SURESTE", "S/SE",
       "SUR", "S/SW", "SURWESTE", "W/SW", "WESTE", "W/NW", "NORWESTE", "N/NW"]
MAR = [(0.5, "RIZADA"), (1.25, "MAREJADILLA"), (2.5, "MAREJADA"), (4, "GRUESA"), (6, "MUY GRUESA"),
       (9, "ARBOLADA"), (14, "MONTAÑOSA"), (99, "ENORME")]


# ------------------------------------------------------------------ lectura del WRF
def dominio_y_hora(f):
    m = re.search(r"wrfout_d(\d+)_(\d{4}-\d\d-\d\d)_(\d\d)", os.path.basename(f))
    return int(m[1]), datetime.fromisoformat(f"{m[2]}T{m[3]}:00:00+00:00")


CAMPOS = ("u", "v", "racha", "slp", "t2", "lluvia", "conv", "nub", "vis", "t850", "u850", "v850")


def a_850(p, x):
    """x interpolado a 850 hPa en ln p; NaN bajo el suelo. p, x: [nivel, celda] de abajo hacia arriba."""
    lp, o = np.log(p), math.log(85000.0)
    k = np.clip(np.argmax(p < 85000.0, axis=0), 1, None)
    n = np.arange(p.shape[1])
    w = (o - lp[k - 1, n]) / (lp[k, n] - lp[k - 1, n])
    r = x[k - 1, n] + w * (x[k, n] - x[k - 1, n])
    return np.where(p[0] > 85000.0, r, np.nan)


def leer_plazo(ruta, celdas):
    """Todas las variables en las celdas (jj, ii) de un wrfout. La lluvia queda acumulada."""
    jj, ii = celdas
    with Dataset(ruta) as d:
        s = lambda k: np.asarray(d[k][0], np.float32)[jj, ii].astype(float)  # noqa: E731
        j0, j1, i0, i1 = jj.min(), jj.max() + 1, ii.min(), ii.max() + 1

        def col(k, nk=None, dj=0, di=0):
            return np.asarray(d[k][0, :nk, j0:j1 + dj, i0:i1 + di], np.float32)

        a, b = jj - j0, ii - i0
        sa, ca = s("SINALPHA"), s("COSALPHA")
        ug, vg = s("U10"), s("V10")
        u, v = ug * ca - vg * sa, vg * ca + ug * sa
        vel = np.hypot(u, v)
        t2, q2, ps, h = s("T2"), s("Q2"), s("PSFC"), s("HGT")
        p = (col("P") + col("PB"))[:, a, b].astype(float)
        th = col("T")[:, a, b] + 300.0
        tk = th * (p / 1e5) ** 0.2857
        U, V = col("U", di=1), col("V", dj=1)
        U, V = 0.5 * (U[:, a, b] + U[:, a, b + 1]), 0.5 * (V[:, a, b] + V[:, a + 1, b])
        ue, ve = U * ca - V * sa, V * ca + U * sa
        cf = col("CLDFRA")[:, a, b]
        ph = p / 100.0
        capa = lambda p1, p2: np.where((ph <= p1) & (ph > p2), cf, 0).max(axis=0)  # noqa: E731
        # La nubosidad alta pesa menos, igual que en redactar_bahias.py
        nub = 100 * np.maximum.reduce([capa(1100, 680), capa(680, 440), 0.6 * capa(440, 50)])
        rho = p[0] / (287.04 * tk[0]) * 1000.0                      # g/m³
        c = lambda k: (np.clip(col(k, 1)[0, a, b], 0, None) * rho if k in d.variables else np.zeros(len(a)))  # noqa: E731
        beta = 144.7 * c("QCLOUD") ** 0.88 + 2.24 * c("QRAIN") ** 0.75 + 10.36 * c("QSNOW") ** 0.7776 + 327.8 * c("QICE")
        vis = np.minimum(10.0, 3.912 / np.maximum(beta, 1e-6))
        rc, rn = s("RAINC"), s("RAINNC")
        racha = np.maximum(vel + 7.71 * s("UST"), s("WSPD10MAX"))
        tv = t2 * (1 + 0.608 * q2)
        return dict(u=u * KT, v=v * KT, racha=racha * KT, slp=ps / 100 * np.exp(G * h / (287.04 * tv)), t2=t2 - 273.15,
                    lluvia=rc + rn, conv=rc, nub=nub, vis=vis, t850=a_850(p, tk) - 273.15, u850=a_850(p, ue) * KT,
                    v850=a_850(p, ve) * KT)


def geometria(ruta):
    with Dataset(ruta) as d:
        la, lo = np.asarray(d["XLAT"][0], float), np.asarray(d["XLONG"][0], float)
        mar = (np.asarray(d["XLAND"][0]) > 1.5)
        if "LAKEMASK" in d.variables:
            mar &= np.asarray(d["LAKEMASK"][0]) < 0.5
        return dict(lat=la, lon=lo, mar=mar, dx=float(d.DX))


# ------------------------------------------------------------------ oleaje
def bajar(ruta):
    if not str(ruta).startswith("http"):
        return Path(ruta).read_bytes()
    q = urllib.request.Request(str(ruta), headers={"User-Agent": "trombas-pronosticos/1.0"})
    with urllib.request.urlopen(q, timeout=40) as r:
        return r.read()


class Oleaje:
    """GFS-Wave que publica MeteoIA (data/ww3): grilla de 0,5° cada 6 h, un byte por valor."""

    def __init__(self, base):
        self.base, self.ok, self.pasos = str(base).rstrip("/"), False, {}
        try:
            self.ix = json.loads(self._leer("indice.json"))
            self.lat = self.ix["lat0"] + self.ix["dlat"] * np.arange(self.ix["nlat"])
            self.lon = self.ix["lon0"] + self.ix["dlon"] * np.arange(self.ix["nlon"])
            self.ok = True
        except Exception as e:
            print(f"  aviso: sin oleaje ({type(e).__name__}: {e})")

    def _leer(self, n):
        return bajar(f"{self.base}/{n}")

    def preparar(self, t0, t1):
        if not self.ok:
            return
        for p in self.ix["plazos"]:
            t = datetime.strptime(p["valido"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC)
            if not t0 <= t <= t1:
                continue
            try:
                a = np.frombuffer(self._leer(p["archivo"]), np.uint8).reshape(len(self.ix["campos"]), len(self.lat), len(self.lon))
                self.pasos[t] = {c["clave"]: np.where(a[k] == self.ix["sin_dato"], np.nan, a[k] / c["escala"])
                                 for k, c in enumerate(self.ix["campos"])}
            except Exception as e:
                print(f"  aviso: oleaje {p['archivo']} no disponible ({e})")

    def puntos(self, mascara):
        """Series [paso, punto] de los puntos con dato donde mascara(lat, lon) es verdadera."""
        if not self.pasos:
            return None
        LO, LA = np.meshgrid(self.lon, self.lat)
        prim = next(iter(self.pasos.values()))["hs"]
        m = mascara(LA, LO) & np.isfinite(prim)
        if not m.any():
            return None
        return {"t": sorted(self.pasos), **{k: np.array([self.pasos[t][k][m] for t in sorted(self.pasos)])
                                            for k in ("hs", "tp", "hw", "hsw", "dsw", "dp")}}

    def oceanico(self, la, lo):
        """Puntos entre 40 y 130 km al oeste de la bahía: el área oceánica, no la celda pegada a la costa."""
        def m(LA, LO):
            x, y = (lo - LO) * 111.19 * math.cos(math.radians(la)), (LA - la) * 111.19
            return (x >= 40) & (x <= 130) & (abs(y) <= 45)
        return self.puntos(m)


def leer_swan(rutas):
    """{bahía: [(hora, altura m)]} de los puntos*.json (rutas separadas por coma), y sus corridas."""
    S, C = {}, set()
    for r in rutas.split(","):
        s, c = leer_swan_uno(r)
        S.update(s)
        if c:
            C.add(c)
    return S, " y ".join(sorted(C)) or None


def leer_swan_uno(ruta):
    try:
        d = json.loads(bajar(ruta))
        f = lambda x: datetime.strptime(x, "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC)  # noqa: E731
        return {p["nombre"]: [(f(s["valido"]), s["hs"]) for s in p["serie"] if s.get("hs") is not None] for p in d["puntos"]}, d["corrida"]
    except Exception as e:
        print(f"  aviso: sin SWAN de {os.path.basename(ruta)} ({type(e).__name__}: {e})")
        return {}, None


# ------------------------------------------------------------------ redacción
def direccion(u, v):
    return (270 - np.degrees(np.arctan2(v, u))) % 360


def media_dir(u, v):
    """Dirección media ponderada por intensidad y constancia (1 = fija, 0 = sin rumbo)."""
    su, sv, s = np.nanmean(u), np.nanmean(v), np.nanmean(np.hypot(u, v))
    return float(direccion(su, sv)), float(np.hypot(su, sv) / max(s, 1e-6))


def difdir(a, b):
    return abs((a - b + 180) % 360 - 180)


def nombre_dir(g):
    return R16[int((g + 11.25) % 360 // 22.5)]


def cinco(x, arriba=False):
    return int(5 * (math.ceil(x / 5 - 0.35) if arriba else math.floor(x / 5 + 0.35)))


def bloque_viento(u, v, racha):
    vel = np.hypot(u, v)
    d, cte = media_dir(u, v)
    p20, p50, p85, p98 = np.percentile(vel, [20, 50, 85, 98])
    lo, hi = cinco(p20), cinco(p85, True)
    hi = max(hi, 5)
    if hi - lo > 10:
        lo = hi - 10
    if hi == lo:
        lo = hi - 5
    return dict(d=d, cte=cte, lo=lo, hi=hi, med=float(p50), max=cinco(p98, True), racha=cinco(np.percentile(racha, 95), True), racha_kt=float(np.percentile(racha, 95)),
                calma=p85 < 4, var=cte < 0.55)


def fuerza(b, con_extremo=True):
    if b["calma"]:
        return ""
    t = f"{b['lo']}/{b['hi']} KT" if b["lo"] else f"2/{b['hi']} KT"
    if con_extremo:
        if b["racha_kt"] >= b["hi"] + 5:
            t += f" RACHAS {max(b['racha'], b['hi'] + 10)} KT"
        elif b["max"] > b["hi"]:
            t += f" OCASIONAL {b['max']} KT"
    return t


def rumbo(b):
    return "CALMA" if b["calma"] else "VARIABLE" if b["var"] else nombre_dir(b["d"])


def une(a, b):
    """¿Dos bloques dicen lo mismo?"""
    if a["calma"] or b["calma"]:
        return a["calma"] and b["calma"]
    if a["var"] != b["var"]:
        return False
    return (a["var"] or difdir(a["d"], b["d"]) < 34) and abs(a["med"] - b["med"]) < 6


def costo(a, b):
    c = abs(a["med"] - b["med"]) + (0 if a["calma"] or b["calma"] or a["var"] or b["var"] else difdir(a["d"], b["d"]) / 6)
    return c + (8 if a["calma"] != b["calma"] or a["var"] != b["var"] else 0)


def tramo(t):
    h = t.astimezone(CL).hour
    return "POR LA MADRUGADA" if h < 6 else "AM" if h < 12 else "PM" if h < 20 else "POR LA NOCHE"


def cambio(a, b, donde):
    """Frase que lleva del bloque a al b."""
    if b["calma"]:
        return f"DISMINUYENDO {donde} A CALMA"
    if a["calma"] or a["var"] != b["var"]:
        return f"VARIANDO {donde} " + ("A VARIABLE " if b["var"] else f"AL {rumbo(b)} ") + fuerza(b)
    if not b["var"] and difdir(a["d"], b["d"]) >= 34 and nombre_dir(a["d"]) != nombre_dir(b["d"]):
        return f"ROLANDO {donde} AL {rumbo(b)} {fuerza(b)}"
    if (b["lo"], b["hi"]) == (a["lo"], a["hi"]):
        return ""
    return f"{'AUMENTANDO' if b['med'] > a['med'] else 'DISMINUYENDO'} {donde} A {fuerza(b)}"


def frase_viento(D, t, sel, maximo=3):
    """Viento del período por tramos del día, a lo más tres."""
    k = np.where(sel)[0]
    u, v, r = D["u"][k], D["v"][k], D["racha"][k]
    grupos = []
    for q, x in enumerate(k):
        n = tramo(t[x])
        if grupos and grupos[-1][0] == n:
            grupos[-1][1].append(q)
        else:
            grupos.append([n, [q]])
    while len(grupos) > 1 and len(grupos[-1][1]) < 2:            # la hora de cierre no abre un tramo
        grupos[-2][1] += grupos.pop()[1]
    b = [(n, q, bloque_viento(u[q], v[q], r[q])) for n, q in grupos]

    def fundir(i):
        q = b[i][1] + b[i + 1][1]
        b[i:i + 2] = [(b[i][0], q, bloque_viento(u[q], v[q], r[q]))]
    while len(b) > 1:
        c = [costo(b[i][2], b[i + 1][2]) for i in range(len(b) - 1)]
        i = int(np.argmin(c))
        if len(b) <= maximo and not une(b[i][2], b[i + 1][2]):
            iguales = [i for i in range(len(b) - 1) if une(b[i][2], b[i + 1][2])]
            if not iguales:
                break
            i = iguales[0]
        fundir(i)
    txt = f"{rumbo(b[0][2])} {fuerza(b[0][2])}".strip()
    for (_, _, a), (n, _, x) in zip(b, b[1:]):
        c = cambio(a, x, n)
        txt += f" {c}" if c else ""
    return txt.replace("  ", " ")


def categoria(x):
    return "DESPEJADO" if x < 20 else "PARCIAL" if x < 55 else "NUBLADO" if x < 85 else "CUBIERTO"


def frase_nubes(D, sel, llueve=False):
    k = np.where(sel)[0]
    med = D["nub"][k].mean(axis=1)
    n = max(1, len(k) // 3)
    a, b, m = categoria(med[:n].mean()), categoria(med[-n:].mean()), categoria(med.mean())
    tope = categoria(med.max())
    if llueve and tope in ("NUBLADO", "CUBIERTO") and tope not in (a, b):
        m = tope                                             # la nube que llueve se nombra, aunque pase rápido
    if a != b:
        return f"{a} VARIANDO A {b}"
    if m != a:
        return f"{a} OCASIONAL {m}"
    return a


def lluvia_periodo(D, sel):
    """(fenómeno, fracción máxima del área con lluvia por hora, mm medios, primera hora con lluvia)"""
    k = np.where(sel)[0]
    k = k[k > 0]
    r = np.maximum(D["lluvia"][k] - D["lluvia"][k - 1], 0)
    c = np.maximum(D["conv"][k] - D["conv"][k - 1], 0)
    frac = (r >= 0.1).mean(axis=1)
    tot = float(r.sum(axis=0).mean())
    if frac.max() < 0.1 or tot < 0.1:
        return "", float(frac.max()), tot, None
    llueve = r[r >= 0.1]
    if c.sum() > 0.4 * r.sum():
        f = "CHUBASCOS"
    elif np.percentile(llueve, 90) < 0.5:
        f = "LLOVIZNA"
    else:
        f = "LLUVIA" if c.sum() < 0.1 * r.sum() else "LLUVIA/CHUBASCOS"
    return f, float(frac.max()), tot, int(k[np.argmax(frac >= 0.1)])


def clase_vis(x):
    # Buena > 5 MN, regular 2 a 5 MN, mala 0,5 a 2 MN, muy mala < 0,5 MN (clases de visibilidad marítima de la OMM)
    return "BUENA" if x > 9.26 else "REGULAR" if x >= 3.7 else "MALA" if x >= 0.93 else "MUY MALA"


def frase_vis(D, t, sel, fen, k0):
    """Devuelve (texto de visibilidad, fenómeno). La celda da un valor por hora: se informa la mejor y la peor."""
    k = np.where(sel)[0]
    v = D["vis"][k, 0]
    i = int(v.argmin()); peor = float(v[i])
    n = lambda x: f"{round(x)}" if x >= 1 else f"{max(0.1, x):.1f}"  # noqa: E731
    if peor >= 9.26:
        s = "BUENA (10 KM)"
    else:
        a, b, c = v[0], v[-1], float(np.median(v))
        if c < 9.26 and clase_vis(c) == clase_vis(peor):
            s = f"{clase_vis(peor)} ({n(peor)}/{n(max(c, peor))} KM)"
        elif a < b:                                            # empieza mala y mejora
            s = f"{clase_vis(peor)} A {clase_vis(v.max())} ({n(peor)}/{n(v.max())} KM)"
        else:
            s = f"{clase_vis(v.max())} A {clase_vis(peor)} ({n(v.max())}/{n(peor)} KM)"
    fx = []
    seco = D["lluvia"][k[i], 0] - D["lluvia"][max(k[i] - 1, 0), 0] < 0.1
    if seco and peor < 5:
        fx.append(f"{'NIEBLA' if peor < 1 else 'NEBLINA'} {tramo(t[k[i]])}")
    if fen:
        x = tramo(t[k0]).replace("POR LA ", "LA ")
        fx.append(fen + (f" DESDE {x}" if k0 - k[0] >= 3 else ""))
    return s, " Y ".join(fx)


def nombre_mar(h):
    return next(n for lim, n in MAR if h < lim)


def frase_mar(a, b):
    """'GRUESA A MAREJADA (3.5/2.5 M)': de la altura inicial a la final, redondeadas a 0,5 m."""
    a, b = (max(0.5, round(x * 2) / 2) for x in (a, b))
    if a == b:
        b = a + 0.5
    x, y = nombre_mar(a), nombre_mar(b)
    return f"{x if x == y else f'{x} A {y}'} ({a:.1f}/{b:.1f} M)"


def mar_oceanico(w, t0, t1):
    s = [i for i, x in enumerate(w["t"]) if t0 - timedelta(hours=1) <= x <= t1 + timedelta(hours=1)] if w else []
    if not s:
        return ""
    hs = np.nanmean(w["hs"][s], axis=1)
    lo, hi = hs.min(), hs.max()
    txt = frase_mar(hi, lo) if hs[-1] < hs[0] and round(hi * 2) != round(lo * 2) else frase_mar(lo, hi)
    if np.nanmean(w["hw"][s]) > np.nanmean(w["hsw"][s]):
        return txt + " COMO MAR DE VIENTO EN AREA OCEANICA"

    def d(i):
        h, a = w["hsw"][i] ** 2, np.radians(w["dsw"][i])
        return math.degrees(math.atan2(np.nansum(h * np.sin(a)), np.nansum(h * np.cos(a)))) % 360
    a, b = d(s[0]), d(s[-1])
    txt += f" COMO MAR DE FONDO DEL {nombre_dir(a)}"
    return txt + (f" VARIANDO AL {nombre_dir(b)}" if difdir(a, b) >= 34 else "") + " EN AREA OCEANICA"


def mar_bahia(serie, t0, t1):
    h = [x for t, x in serie or [] if t0 <= t <= t1]
    if len(h) < 3:
        return ""
    a, b = nombre_mar(min(h)), nombre_mar(max(h))
    if max(h) - min(h) < 0.3:                                 # una décima en torno al límite no es un cambio
        a = b
    if a != b and h[-1] < h[0]:
        a, b = b, a
    return f"{a if a == b else f'{a} VARIANDO A {b}'} ({min(h):.1f}/{max(h):.1f} M) EN BAHIA"


def sinoptica(D, t, sel, lat):
    """Situación sinóptica con los nombres de los informes, por reglas sobre presión, viento, lluvia y T a 850 hPa.

    Frontal: llueve en al menos un tercio del área y el viento rola del norte al suroeste (o la presión tiene su mínimo
    dentro del período). Prefrontal: viento del norte con presión en descenso. Postfrontal: chubascos o lluvia con
    viento del suroeste y presión en ascenso. Vaguada costera (norte de 38° S): la costa se calienta en 850 hPa y su
    presión cae con viento del este en altura. Lo demás se decide por la presión: anticiclón o margen anticiclónico.
    """
    k = np.where(sel)[0]
    p = D["slp"][k].mean(axis=1)
    n = max(2, len(k) // 4)
    tend = p[-n:].mean() - p[:n].mean()
    d0, _ = media_dir(D["u"][k[:n]], D["v"][k[:n]])
    d1, _ = media_dir(D["u"][k[-n:]], D["v"][k[-n:]])
    norte = lambda x: x >= 290 or x <= 40  # noqa: E731
    sw = lambda x: 170 < x < 290  # noqa: E731
    _, frac, mm, _ = lluvia_periodo(D, sel)
    kmin = int(p.argmin())
    dentro = 0.15 * len(p) < kmin < 0.85 * len(p) and p[0] - p[kmin] > 1.5 and p[-1] - p[kmin] > 1.5
    la = lat
    base = p.mean()
    if frac >= 0.33 and mm >= 1 and ((norte(d0) and sw(d1)) or (dentro and norte(d0))):
        s = "FRONTAL"
    elif norte(d1) and tend <= -2:
        s = "PREFRONTAL A FRONTAL" if frac >= 0.33 and mm >= 1 else "PREFRONTAL"
    elif frac >= 0.33 and mm >= 1 and norte(d0):
        s = "FRONTAL"
    elif frac >= 0.2 and sw(d1) and tend >= 2:
        s = "POSTFRONTAL"
    elif base < 1005:
        s = "BAJA PRESION"
    else:
        s = "ANTICICLON" if base >= 1022 else "MARGEN ANTICICLONICO"
        if base < 1010:
            s = "MARGEN DEPRESIONARIO"
        elif frac >= 0.15 and mm >= 0.2:
            s += " CON LIGERA INESTABILIDAD"
        if la > -38:
            este = D["costa"]
            T, ue, pc = (D[c][k][:, este] for c in ("t850", "u850", "slp"))
            dT = np.nanmean(T[-n:]) - np.nanmean(T[:n])
            if dT >= 3 and pc[-n:].mean() - pc[:n].mean() <= -2 and np.nanmean(ue[-n:]) < 0:
                s += " A VAGUADA COSTERA"
            elif dT <= -3 and np.nanmean(ue[:n]) < 0:
                s = "VAGUADA COSTERA A " + s
    return s


def periodo(b, t, t0, t1):
    D, sel = b["D"], (t >= t0) & (t <= t1)
    fen, _, _, k0 = lluvia_periodo(D, sel)
    vis, fx = frase_vis(D, t, sel, fen, k0)
    tt = D["t2"][sel]
    return dict(desde=iso(t0), hasta=iso(t1), sinoptica=sinoptica(b["E"], t, sel, b["lat"]), nubosidad=frase_nubes(D, sel, bool(fen)),
                visibilidad=vis, fenomeno=fx, viento=limpio(frase_viento(D, t, sel)), mar=mar_oceanico(b["ola"], t0, t1),
                mar_bahia=mar_bahia(b["swan"], t0, t1), tmin=round(float(tt.min())), tmax=round(float(tt.max())))


def evolucion(b, t):
    """Tabla cada 3 h: ver "columnas" en la salida."""
    f, D, w = [], b["D"], b["ola"]
    sw = dict(b["swan"] or [])
    for k in range(3, len(t), 3):
        i = w["t"].index(t[k]) if w and t[k] in w["t"] else None
        f.append([iso(t[k]), round(float(direccion(D["u"][k, 0], D["v"][k, 0]))) % 360, round(float(np.hypot(D["u"][k, 0], D["v"][k, 0]))),
                  round(float(D["racha"][k, 0])), round(float(D["nub"][k, 0])),
                  round(float(max(D["lluvia"][k, 0] - D["lluvia"][k - 3, 0], 0)), 1), round(float(D["vis"][k, 0]), 1),
                  round(float(D["slp"][k, 0]), 1), round(float(D["t2"][k, 0])),
                  None if i is None else round(float(np.nanmean(w["hs"][i])), 1), sw.get(t[k])])
    return f


def iso(t):
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ")


def gfh(t, z):
    return t.astimezone(z).strftime("%d%H%M")


def limpio(s):
    return re.sub(r"\s+", " ", s).strip()


# ------------------------------------------------------------------ programa
def texto(b, out):
    """Informe corrido con el orden de los boletines de bahía del Centro Meteorológico de Talcahuano."""
    h = lambda s: gfh(datetime.strptime(s, "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC), CL)  # noqa: E731

    def cuerpo(p):
        s = f"{p['nubosidad']}, VIS {p['visibilidad']}{' ' + p['fenomeno'] if p['fenomeno'] else ''}, VIENTO {p['viento']}"
        return s + (f", MAR {p['mar']}" if p["mar"] else "") + (f", {p['mar_bahia']}" if p["mar_bahia"] else "") + "."
    L = [AVISO, "", f"INFORME METEOROLOGICO MARITIMO PARA BAHIA DE {sin_tilde(b['nombre'])} (MODELO WRF)."]
    for q, p in enumerate(b["periodos"]):
        L.append(f"{'PRONOSTICO ' if q else ''}VALIDO DESDE {h(p['desde'])} HASTA {h(p['hasta'])} HORA LOCAL.")
        L += ["", "SITUACION SINOPTICA:", p["sinoptica"] + ".", "", "PRONOSTICO:", cuerpo(p), ""] if q == 0 else [f"{p['sinoptica']}, {cuerpo(p)}", ""]
        # De día la máxima, de noche la mínima, como en el informe oficial
        dia = 6 <= datetime.strptime(p["desde"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC).astimezone(CL).hour < 18
        L += [f"TEMPERATURA {'MAXIMA' if dia else 'MINIMA'} PROBABLE SOBRE EL MAR: {p['tmax'] if dia else p['tmin']}°C.", ""]
    L.append(f"CORRIDA WRF {out['corrida'][8:10]}{out['corrida'][11:13]}00 UTC.")
    return "\n".join(L)


def sin_tilde(s):
    return s.upper().translate(str.maketrans("ÁÉÍÓÚ", "AEIOU"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("corrida"); ap.add_argument("salida")
    ap.add_argument("--ww3", default="https://meteoia.cl/data/ww3")
    ap.add_argument("--swan", default=",".join(
        f"https://meteoia.cl/data/nubes_mia/swan/{x}.json" for x in ("puntos_talcahuano", "puntos_sur")))
    a = ap.parse_args()
    corrida = Path(a.corrida)
    por = {}
    for f in glob.glob(str(corrida / "wrfout_d02_*")) + glob.glob(str(corrida / "finos" / "wrfout_d04_*")):
        dom, h = dominio_y_hora(f)
        por.setdefault(dom, {})[h] = f
    if 2 not in por:
        raise SystemExit(f"Faltan los wrfout d02 en {corrida}")
    tt = sorted(por[2]); t = np.array(tt)
    ini, fin = tt[0], tt[-1]
    if len(tt) < 37 or (fin - ini).total_seconds() / 3600 != len(tt) - 1:
        raise SystemExit(f"La corrida no trae salidas horarias completas ({len(tt)} plazos)")
    if set(por.get(4, {})) != set(tt):
        por.pop(4, None)                                     # sin 1 km completo se usa el nido de 3 km
    geo = {d: geometria(por[d][ini]) for d in por}

    # Celda de cada bahía (la de mar más cercana, 1 km donde alcanza) y mar a menos de 90 km para la sinóptica
    bahias, pedidos = [], {d: [] for d in por}
    for nom, la, lo in BAHIAS:
        for dom in sorted(por, reverse=True):
            g, m = geo[dom], BORDE[dom]
            d = np.hypot((g["lat"] - la) * 111.19, (g["lon"] - lo) * 111.19 * math.cos(math.radians(la)))
            dm = np.where(g["mar"], d, np.inf)
            j, i = np.unravel_index(dm.argmin(), d.shape)
            if m <= j < d.shape[0] - m and m <= i < d.shape[1] - m and dm[j, i] <= 5:
                break
        else:
            print(f"  aviso: {nom} sin celda de mar a menos de 5 km; se omite")
            continue
        b = dict(nombre=nom, lat=la, lon=lo, resolucion=f"{g['dx'] / 1000:.0f} km",
                 celda=[round(float(g["lat"][j, i]), 3), round(float(g["lon"][j, i]), 3)])
        g = geo[2]
        d = np.hypot((g["lat"] - la) * 111.19, (g["lon"] - lo) * 111.19 * math.cos(math.radians(la)))
        ej, ei = np.where((d < 90) & g["mar"]); s = (ej % 3 == 0) & (ei % 3 == 0); m = BORDE[2]
        s &= (ei >= m) & (ei < d.shape[1] - m)
        pedidos[dom].append((b, "D", np.array([j]), np.array([i])))
        pedidos[2].append((b, "E", ej[s], ei[s]))
        bahias.append(b)
    for dom, L in pedidos.items():                            # una sola pasada por archivo
        if not L:
            continue
        J, I = np.concatenate([x[2] for x in L]), np.concatenate([x[3] for x in L])
        S = {c: np.empty((len(tt), len(J))) for c in CAMPOS}
        for q, h in enumerate(tt):
            for c, val in leer_plazo(por[dom][h], (J, I)).items():
                S[c][q] = val
        o = 0
        for b, k, jj, ii in L:
            b[k] = {c: S[c][:, o:o + len(jj)] for c in CAMPOS}
            if k == "E":
                x = geo[2]["lon"][jj, ii]
                b[k]["costa"] = x >= np.percentile(x, 75)     # el cuarto de celdas más cercano a la costa
            o += len(jj)
    for b in bahias:
        for k in "DE":
            if not all(np.isfinite(b[k][c]).all() for c in CAMPOS if "850" not in c):
                raise SystemExit("El WRF trae valores no finitos: no se redacta")

    ola = Oleaje(a.ww3); ola.preparar(ini, fin + timedelta(hours=6))
    swan, c_swan = leer_swan(a.swan)
    # Períodos de 08 a 20 y de 20 a 08 hora local, desde las 08 del día de la corrida
    t0 = datetime(ini.year, ini.month, ini.day, 8, tzinfo=CL)
    per = [(t0 + timedelta(hours=12 * k), t0 + timedelta(hours=12 * (k + 1))) for k in range(3)]
    per = [(x, y) for x, y in per if x >= ini and y <= fin]
    if not per:
        raise SystemExit("La corrida no cubre ningún período completo")
    out = {"version": VERSION, "corrida": ini.strftime("%Y-%m-%dT%HZ"), "generado": iso(datetime.now(UTC)), "oficial": False, "aviso": AVISO,
           "fuente": "WRF 4.8.1 ARW propio (MeteoIA); condiciones iniciales y de borde GFS 0,25° (NOAA)",
           "oleaje": f"GFS-Wave (WAVEWATCH III, NOAA), corrida {ola.ix['corrida']}" if ola.pasos else None,
           "swan": f"SWAN de MeteoIA (piloto en validación), corrida {c_swan}" if c_swan else None,
           "columnas": ["valida", "dir", "viento_kt", "racha_kt", "nub_pct", "lluvia_mm_3h", "vis_km", "slp_hpa", "t2_c", "ola_oceanica_m", "ola_bahia_m"],
           "bahias": []}
    for b in bahias:
        b["ola"], b["swan"] = ola.oceanico(b["lat"], b["lon"]), swan.get(b["nombre"])
        f = {k: b[k] for k in ("nombre", "lat", "lon", "resolucion", "celda")}
        f["periodos"] = [periodo(b, t, x, y) for x, y in per]
        f["evolucion"] = evolucion(b, t)
        f["texto"] = texto(f, out)
        out["bahias"].append(f)
    sal = Path(a.salida); sal.parent.mkdir(parents=True, exist_ok=True)
    tmp = sal.with_suffix(".tmp")
    tmp.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8"); tmp.replace(sal)
    print(f"Pronósticos WRF {out['corrida']}: {len(out['bahias'])} bahías → {sal} ({sal.stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
