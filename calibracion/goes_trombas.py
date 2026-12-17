#!/usr/bin/env python3
"""Reanálisis satelital de las trombas del catálogo: temperatura de brillo del canal 13 de GOES-East (10,3 µm, 2 km).

Pregunta: ¿las trombas registradas ocurrieron bajo nubes convectivas de topes fríos, y qué tan fríos? Se compara cada
tromba con días de control en el mismo lugar y la misma época del año, con exactamente el mismo muestreo horario.

Datos: producto ABI L2 "Cloud and Moisture Imagery" (CMIPF, disco completo) en los buckets públicos de NOAA en AWS:
noaa-goes16 hasta el 6 de abril de 2025 y noaa-goes19 desde el 7 de abril de 2025 (cambio de GOES-East). Sin cuenta
ni clave. Se lee solo la porción del archivo HDF5 que cubre cada caja (lectura parcial por rangos HTTP).

Muestreo
  · Tromba con hora: barridos cada 30 min de −180 a +60 min. Métrica del evento: el mínimo en la ventana −90 a +30 min
    (tolera la imprecisión de la hora del catálogo y el desfase entre el topo más frío y el embudo).
  · Tromba sin hora: barridos a las 12, 14, 16, 18, 20 y 22 UTC (09 a 19 hora de Chile). Métrica: el mínimo del día.
  · Controles: la misma fecha (día y mes) en los demás años con GOES-East (2018 a 2026), mismas horas que la métrica.
    Se excluyen las fechas a ±3 días de cualquier tromba del catálogo.
Estadísticas en círculos de 25 y 50 km alrededor del punto (el de 50 km absorbe el paralaje, de unos 5 km a esta
latitud, y el error de posición del catálogo): T mínima, percentil 5, mediana, desviación estándar y fracción de
píxeles bajo −20, −30 y −40 °C.

Salida: calibracion/resultados/goes_trombas.json (todo) y goes_trombas_resumen.json (comparación evento/control).
Se puede interrumpir y retomar: lo ya leído se guarda cada pocos barridos y no se vuelve a pedir.
Uso:  python calibracion/goes_trombas.py [--max-min 270] [--controles 6] [--hilos 6]
"""
import argparse
import json
import random
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from comun import RAIZ, eventos, hora_utc  # noqa: E402

SALIDA = RAIZ / "calibracion" / "resultados"
ARCH = SALIDA / "goes_trombas.json"
RESUMEN = SALIDA / "goes_trombas_resumen.json"
CAB = {"User-Agent": "MeteoIA/1.0 (meteoia.cl; reanalisis satelital de trombas)"}
CAMBIO_GOES19 = datetime(2025, 4, 7, tzinfo=timezone.utc)
INICIO_GOES16 = datetime(2017, 3, 1, tzinfo=timezone.utc)
ANIOS_CONTROL = range(2018, 2027)
RADIOS_KM = (25, 50)
UMBRALES = (-20, -30, -40)
OFFSETS_SERIE = list(range(-180, 61, 30))
OFFSETS_METRICA = [-90, -60, -30, 0, 30]
HORAS_SIN_HORA = [12, 14, 16, 18, 20, 22]
CANAL = 13
_listas = {}


def log(*a):
    print(*a, flush=True)


def bucket(t):
    return "noaa-goes19" if t >= CAMBIO_GOES19 else "noaa-goes16"


def listar(bkt, prefijo, canal=CANAL):
    clave = (bkt, prefijo, canal)
    if clave in _listas:
        return _listas[clave]
    out, token = [], None
    while True:
        q = {"list-type": "2", "prefix": prefijo}
        if token:
            q["continuation-token"] = token
        r = requests.get(f"https://{bkt}.s3.amazonaws.com/", params=q, headers=CAB, timeout=60)
        r.raise_for_status()
        raiz = ElementTree.fromstring(r.content)
        ns = raiz.tag.split("}")[0].strip("{") if raiz.tag.startswith("{") else ""
        pre = "{%s}" % ns if ns else ""
        for c in raiz.iter(pre + "Contents"):
            k = c.find(pre + "Key").text
            if f"C{canal:02d}_" in k and k.endswith(".nc"):
                out.append(k)
        t = raiz.find(pre + "NextContinuationToken")
        if t is None or not t.text:
            break
        token = t.text
    _listas[clave] = out
    return out


def inicio(k):
    m = re.search(r"_s(\d{4})(\d{3})(\d{2})(\d{2})(\d{2})", k)
    return datetime(int(m[1]), 1, 1, int(m[3]), int(m[4]), int(m[5]), tzinfo=timezone.utc) + timedelta(days=int(m[2]) - 1)


def barrido_cercano(t, tol_min=10, canal=CANAL):
    """Clave del barrido de disco completo más cercano a t (± tol_min) o None."""
    bkt = bucket(t)
    cand = []
    for h in (t - timedelta(hours=1), t, t + timedelta(hours=1)):
        cand += listar(bkt, f"ABI-L2-CMIPF/{h:%Y}/{h.timetuple().tm_yday:03d}/{h:%H}/", canal)
    if not cand:
        return None, bkt
    k = min(cand, key=lambda c: abs((inicio(c) - t).total_seconds()))
    return (k if abs((inicio(k) - t).total_seconds()) <= tol_min * 60 else None), bkt


def _attr(ds, k, d=None):
    a = ds.attrs.get(k, d)
    return None if a is None else float(np.asarray(a).ravel()[0])


def _escalar(ds, crudo):
    v = crudo.astype(np.float32)
    fv = _attr(ds, "_FillValue")
    malo = (crudo == fv) if fv is not None else np.zeros(crudo.shape, bool)
    v = v * (_attr(ds, "scale_factor", 1.0)) + (_attr(ds, "add_offset", 0.0))
    v[malo] = np.nan
    return v


def leer_caja(h, lat0, lon0, r_km=max(RADIOS_KM)):
    """Temperaturas (°C) y distancias (km) de los píxeles a menos de r_km del punto, desde un HDF5 abierto."""
    from pyproj import Proj
    p = h["goes_imager_projection"].attrs
    g = lambda k: float(np.asarray(p[k]).ravel()[0])  # noqa: E731
    H = g("perspective_point_height")
    sw = p.get("sweep_angle_axis", b"x")
    sw = sw.decode() if isinstance(sw, bytes) else str(sw)
    proj = Proj(proj="geos", h=H, lon_0=g("longitude_of_projection_origin"), a=g("semi_major_axis"),
                b=g("semi_minor_axis"), sweep=sw)
    x = _escalar(h["x"], h["x"][:]).astype(np.float64)
    y = _escalar(h["y"], h["y"][:]).astype(np.float64)
    d = (r_km + 10) / 111.0
    la = np.linspace(lat0 - d, lat0 + d, 9)
    lo = np.linspace(lon0 - d / np.cos(np.radians(lat0)), lon0 + d / np.cos(np.radians(lat0)), 9)
    LO, LA = np.meshgrid(lo, la)
    X, Y = proj(LO, LA)
    col = (np.asarray(X) / H - x[0]) / (x[1] - x[0])
    fil = (np.asarray(Y) / H - y[0]) / (y[1] - y[0])
    if not (np.isfinite(col).all() and np.isfinite(fil).all()):
        raise ValueError("caja fuera del disco")
    n_f, n_c = h["CMI"].shape
    r0, r1 = max(0, int(fil.min()) - 2), min(n_f, int(np.ceil(fil.max())) + 3)
    c0, c1 = max(0, int(col.min()) - 2), min(n_c, int(np.ceil(col.max())) + 3)
    V = _escalar(h["CMI"], h["CMI"][r0:r1, c0:c1]) - 273.15
    XX, YY = np.meshgrid(x[c0:c1] * H, y[r0:r1] * H)
    plon, plat = proj(XX, YY, inverse=True)
    plon, plat = np.asarray(plon), np.asarray(plat)
    ok = np.isfinite(plat) & (np.abs(plat) <= 90)
    dist = np.full(V.shape, np.inf)
    dlat = np.radians(plat[ok] - lat0)
    dlon = np.radians(plon[ok] - lon0)
    a = np.sin(dlat / 2) ** 2 + np.cos(np.radians(lat0)) * np.cos(np.radians(plat[ok])) * np.sin(dlon / 2) ** 2
    dist[ok] = 2 * 6371.0 * np.arcsin(np.sqrt(np.clip(a, 0, 1)))
    return V, dist


def estadisticas(V, dist):
    out = {}
    for r in RADIOS_KM:
        v = V[(dist <= r) & np.isfinite(V)]
        if v.size < 10:
            out[str(r)] = None
            continue
        e = {"n": int(v.size), "tmin": round(float(v.min()), 1), "p05": round(float(np.percentile(v, 5)), 1),
             "p50": round(float(np.median(v)), 1), "std": round(float(v.std()), 2)}
        for u in UMBRALES:
            e[f"f{-u}"] = round(float((v <= u).mean()), 3)
        out[str(r)] = e
    return out


def medir(t, lat, lon):
    """Estadísticas del barrido más cercano a t en el punto. Devuelve dict (con 'error' si no se pudo)."""
    import fsspec
    import h5py
    try:
        k, bkt = barrido_cercano(t)
        if not k:
            return {"error": "sin barrido"}
        f = fsspec.open(f"https://{bkt}.s3.amazonaws.com/{k}", "rb", block_size=2 ** 20, cache_type="blockcache",
                        headers=CAB).open()
        with h5py.File(f, "r") as h:
            V, dist = leer_caja(h, lat, lon)
        return {"barrido": inicio(k).strftime("%Y-%m-%dT%H:%MZ"), "satelite": bkt.replace("noaa-goes", "GOES-"),
                **estadisticas(V, dist)}
    except Exception as e:  # noqa: BLE001
        return {"error": f"{type(e).__name__}: {str(e)[:120]}"}


def tareas_evento(e, fechas_excluidas, n_control, rng):
    """Lista de (clave, tipo, t) a medir para una tromba y sus controles."""
    hu = hora_utc(e)
    d0 = date.fromisoformat(e["fecha"])
    if hu:
        horas_ev = [(o, hu + timedelta(minutes=o)) for o in OFFSETS_SERIE]
        rel_ctrl = [(o, (hu + timedelta(minutes=o))) for o in OFFSETS_METRICA]
    else:
        horas_ev = [(hh, datetime(d0.year, d0.month, d0.day, hh, tzinfo=timezone.utc)) for hh in HORAS_SIN_HORA]
        rel_ctrl = horas_ev
    out = [(f"{e['id']}|ev|{o}", "evento", t) for o, t in horas_ev]
    anios = [a for a in ANIOS_CONTROL if a != d0.year]
    rng.shuffle(anios)
    n = 0
    for a in anios:
        try:
            dc = d0.replace(year=a)
        except ValueError:          # 29 de febrero
            continue
        if any(abs((dc - x).days) <= 3 for x in fechas_excluidas):
            continue
        if datetime(dc.year, dc.month, dc.day, tzinfo=timezone.utc) > datetime.now(timezone.utc) - timedelta(days=2):
            continue
        for o, t in rel_ctrl:
            tc = t.replace(year=a) if (t.month, t.day) != (2, 29) else None
            if tc:
                out.append((f"{e['id']}|c{a}|{o}", f"control {a}", tc))
        n += 1
        if n >= n_control:
            break
    return out


def metrica(meds, claves, r="50"):
    """Mínimo de tmin y máximo de f20/f30 entre los barridos dados."""
    vals = [meds[k][r] for k in claves if k in meds and meds[k].get(r)]
    if not vals:
        return None
    return {"tmin": min(v["tmin"] for v in vals), "p05": min(v["p05"] for v in vals),
            "f20": max(v["f20"] for v in vals), "f30": max(v["f30"] for v in vals), "f40": max(v["f40"] for v in vals),
            "std": max(v["std"] for v in vals), "barridos": len(vals)}


def resumir(evs, meds):
    from scipy.stats import mannwhitneyu
    filas = []
    for e in evs:
        hu = hora_utc(e)
        offs = OFFSETS_METRICA if hu else HORAS_SIN_HORA
        ev = {r: metrica(meds, [f"{e['id']}|ev|{o}" for o in offs], r) for r in ("25", "50")}
        ctr = {}
        for k in meds:
            i, tipo, o = k.split("|")
            if i == e["id"] and tipo.startswith("c"):
                ctr.setdefault(tipo[1:], []).append(k)
        cm = {a: {r: metrica(meds, ks, r) for r in ("25", "50")} for a, ks in ctr.items()}
        # Ambos umbrales (T mín ≤ −40 °C y DE ≥ 10 °C) en un mismo barrido, no en barridos distintos de la ventana
        misma = lambda ks: any((meds.get(k, {}).get("50") or {}).get("tmin", 99) <= -40 and  # noqa: E731
                               (meds.get(k, {}).get("50") or {}).get("std", 0) >= 10 for k in ks)
        ev_misma = misma([f"{e['id']}|ev|{o}" for o in offs])
        cm_misma = {a: misma(ks) for a, ks in ctr.items()}
        serie = [{"min": o, **(meds.get(f"{e['id']}|ev|{o}", {}).get("50") or {})} for o in OFFSETS_SERIE] if hu else None
        filas.append({"id": e["id"], "fecha": e["fecha"], "hora": e.get("hora"), "lugar": e.get("lugar"),
                      "lat": e["lat"], "lon": e["lon"], "evento": ev, "controles": cm, "serie_50km": serie,
                      "misma_imagen_40_10": {"evento": ev_misma, "controles": cm_misma}})
    # Un caso sin ventana válida no aporta controles (antes se sumaban: 214 en vez de 208)
    filas = [f for f in filas if f["evento"].get("50")]
    comp = {}
    for r in ("25", "50"):
        E = [f["evento"][r] for f in filas if f["evento"].get(r)]
        C = [c[r] for f in filas for c in f["controles"].values() if c.get(r)]
        if len(E) < 5 or len(C) < 10:
            continue
        bloque = {"n_eventos": len(E), "n_controles": len(C)}
        for var in ("tmin", "p05", "f20", "f30"):
            a, b = np.array([x[var] for x in E]), np.array([x[var] for x in C])
            alt = "less" if var in ("tmin", "p05") else "greater"
            bloque[var] = {"mediana_evento": round(float(np.median(a)), 2), "mediana_control": round(float(np.median(b)), 2),
                           "p25_evento": round(float(np.percentile(a, 25)), 2), "p75_evento": round(float(np.percentile(a, 75)), 2),
                           "p_mann_whitney": float(f"{mannwhitneyu(a, b, alternative=alt).pvalue:.3g}")}
        for u in (-10, -20, -30, -40):
            pe = float(np.mean([x["tmin"] <= u for x in E]))
            pc = float(np.mean([x["tmin"] <= u for x in C]))
            bloque[f"tmin<={u}"] = {"eventos": round(pe, 3), "controles": round(pc, 3),
                                   "razon": round(pe / pc, 2) if pc > 0 else None}
        # Percentil de cada tromba entre sus propios controles (0 = más frío que todos)
        pct = []
        for f in filas:
            ev = f["evento"].get(r)
            cs = [c[r]["tmin"] for c in f["controles"].values() if c.get(r)]
            if ev and len(cs) >= 3:
                pct.append(float(np.mean([c <= ev["tmin"] for c in cs])))
        if pct:
            bloque["percentil_propio_tmin"] = {"mediana": round(float(np.median(pct)), 2), "n": len(pct),
                                               "fraccion_mas_fria_que_todos": round(float(np.mean([p == 0 for p in pct])), 2)}
        comp[r + "_km"] = bloque
    # Ambos criterios en un mismo barrido (50 km)
    me = [f["misma_imagen_40_10"]["evento"] for f in filas]
    mc = [v for f in filas for a_, v in f["misma_imagen_40_10"]["controles"].items() if f["controles"].get(a_, {}).get("50")]
    comp["misma_imagen_tmin<=-40_de>=10"] = {"eventos": f"{sum(me)}/{len(me)}", "controles": f"{sum(mc)}/{len(mc)}"}
    # Comparación principal: una observación por fecha (media de casos frente a mediana de sus controles)
    from scipy.stats import wilcoxon
    por = {}
    for f in filas:
        por.setdefault(f["fecha"], []).append(f)
    E = np.array([np.mean([f["evento"]["50"]["tmin"] for f in fs]) for fs in por.values()])
    C = np.array([np.median([c["50"]["tmin"] for f in fs for c in f["controles"].values() if c.get("50")]) for fs in por.values()])
    comp["por_fecha_50km"] = {"fechas": len(E), "mas_frias": int((E < C).sum()), "mediana_diferencia": round(float(np.median(E - C)), 2),
                              "p_wilcoxon_unilateral": float(f"{wilcoxon(E, C, alternative='less').pvalue:.3g}"),
                              "p_wilcoxon_bilateral": float(f"{wilcoxon(E, C).pvalue:.3g}")}
    return filas, comp


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-min", type=float, default=270, help="minutos de trabajo antes de guardar y salir")
    ap.add_argument("--controles", type=int, default=6)
    ap.add_argument("--hilos", type=int, default=6)
    a = ap.parse_args()
    t0 = time.time()
    SALIDA.mkdir(parents=True, exist_ok=True)
    meds = json.loads(ARCH.read_text(encoding="utf-8"))["mediciones"] if ARCH.exists() else {}
    todos = eventos()
    fechas = [date.fromisoformat(e["fecha"]) for e in todos]
    evs = [e for e in todos if (hora_utc(e) or datetime.fromisoformat(e["fecha"] + "T12:00+00:00")) >= INICIO_GOES16]
    rng = random.Random(2026)
    tareas = [x for e in evs for x in tareas_evento(e, fechas, a.controles, rng)]
    pend = [x for x in tareas if x[0] not in meds or "error" in meds[x[0]] and meds[x[0]]["error"] != "sin barrido"]
    log(f"goes_trombas: {len(evs)} trombas desde 2017, {len(tareas)} barridos, {len(pend)} pendientes")

    def guardar():
        ARCH.write_text(json.dumps({"generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
                                    "mediciones": meds}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    hechos = 0
    with ThreadPoolExecutor(a.hilos) as pool:
        for i in range(0, len(pend), a.hilos * 4):
            if (time.time() - t0) / 60 > a.max_min:
                log("tiempo agotado; se guarda lo hecho y se retoma en la próxima corrida")
                break
            lote = pend[i:i + a.hilos * 4]
            res = pool.map(lambda x: medir(x[2], *coords[x[0].split("|")[0]]), lote)
            for (k, _, t), r in zip(lote, res):
                meds[k] = {"t": t.strftime("%Y-%m-%dT%H:%MZ"), **r}
            hechos += len(lote)
            guardar()
            err = sum(1 for k, _, _ in lote if "error" in meds[k])
            log(f"  {hechos}/{len(pend)} · {err} sin dato en el lote · {(time.time() - t0) / 60:.0f} min")
    guardar()
    filas, comp = resumir(evs, meds)
    faltan = sum(1 for x in tareas if x[0] not in meds)
    RESUMEN.write_text(json.dumps({"generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
                                   "completo": faltan == 0, "faltan": faltan,
                                   "metodo": __doc__.split("Salida:")[0].strip(), "comparacion": comp, "trombas": filas},
                                  ensure_ascii=False, indent=1), encoding="utf-8")
    log(json.dumps(comp, ensure_ascii=False, indent=1))


coords = {e["id"]: (e["lat"], e["lon"]) for e in eventos()}

if __name__ == "__main__":
    main()
