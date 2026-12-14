#!/usr/bin/env python3
"""Firma satelital de las trombas registradas: GOES-16/19 (canal 13, 10,3 µm) y rayos GLM alrededor de cada evento.

Para cada evento del catálogo (data/trombas_eventos.json) desde 2017 con hora y posición:
  1. Pasa la hora local de Chile a UTC con la zona horaria histórica (America/Santiago; Aysén: America/Coyhaique;
     Magallanes: America/Punta_Arenas). La tabla de zonas incluye los cambios de horario de invierno y verano de cada año.
  2. Busca en el archivo público de NOAA en AWS (sin cuenta) todos los barridos del disco completo entre 2 horas antes
     y 30 minutos después: GOES-16 hasta el 4 de abril de 2025 (GOES-East), GOES-19 desde entonces.
  3. En un radio de 25 km alrededor del punto calcula la temperatura de brillo mínima y el percentil 10, y con ellas
     la tasa de enfriamiento del tope (°C por 15 min, la unidad de los umbrales publicados).
  4. Cuenta los destellos del detector de rayos GLM a 25 y 50 km, de 60 minutos antes a 15 minutos después.
  5. Guarda una lámina por caso (imagen IR del barrido más cercano y la serie de tiempo) y una tabla resumen.

Umbrales de referencia para comparar (no se usan para filtrar):
  Roberts y Rutledge (2003), Wea. Forecasting: enfriamiento de −4 °C/15 min (crecimiento débil) y −8 °C/15 min (vigoroso)
  con el tope ya bajo 0 °C. Mecikalski y Bedka (2006), Mon. Wea. Rev.: tope bajo 0 °C y paso bajo 0 °C en los 30 min previos.

Limitación: el cálculo es euleriano (sobre el punto fijo, no siguiendo a la nube). El radio de 25 km reduce, pero no
elimina, el efecto de nubes que entran o salen del círculo.

Uso:  python calibracion/goes_trombas.py [--caso ID] [--salida carpeta]
"""
import argparse
import csv
import io
import json
import re
import sys
import time
import zoneinfo
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import requests

RAIZ = Path(__file__).resolve().parent.parent
CAB = {"User-Agent": "trombas_marinas/1.0 (calibración satelital de avisos de trombas; uso no comercial)"}
CAMBIO_G19 = datetime(2025, 4, 4, 15, 0, tzinfo=timezone.utc)      # GOES-19 pasa a ser GOES-East
ANTES, DESPUES = 120, 30                                             # minutos de la ventana IR
GLM_ANTES, GLM_DESPUES = 60, 15
R1, R2 = 25.0, 50.0                                                  # km
ZONAS = {"Aysén": "America/Coyhaique", "Magallanes": "America/Punta_Arenas"}
S = requests.Session()
S.headers.update(CAB)


def log(*a):
    print(*a, flush=True)


# ------------------------------------------------------------------ hora del evento
def hora_utc(e):
    """(hora UTC, hora local, exactitud). Toma la primera hora HH:MM del campo; un rango usa su inicio."""
    m = re.search(r"(\d{1,2}):(\d{2})", e.get("hora") or "")
    if not m:
        return None, None, None
    zona = zoneinfo.ZoneInfo(ZONAS.get(e.get("region"), "America/Santiago"))
    loc = datetime.fromisoformat(e["fecha"]).replace(hour=int(m.group(1)), minute=int(m.group(2)), tzinfo=zona)
    texto = e["hora"]
    if "-" in texto:
        exact = "rango"
    elif m.group(2) in ("00", "30"):
        exact = "redondeada"
    else:
        exact = "al minuto"
    return loc.astimezone(timezone.utc), loc, exact


# ------------------------------------------------------------------ archivo NOAA en AWS
def bucket(t):
    return "noaa-goes19" if t >= CAMBIO_G19 else "noaa-goes16"


def listar(bk, prefijo):
    out, token = [], None
    while True:
        q = {"list-type": "2", "prefix": prefijo}
        if token:
            q["continuation-token"] = token
        for i in range(3):
            try:
                r = S.get(f"https://{bk}.s3.amazonaws.com/", params=q, timeout=40)
                r.raise_for_status()
                break
            except Exception:
                if i == 2:
                    raise
                time.sleep(2)
        raiz = ElementTree.fromstring(r.content)
        ns = raiz.tag.split("}")[0] + "}" if raiz.tag.startswith("{") else ""
        out += [c.find(ns + "Key").text for c in raiz.findall(ns + "Contents")]
        t = raiz.find(ns + "NextContinuationToken")
        if t is None or not t.text:
            return out
        token = t.text


def t_inicio(clave):
    m = re.search(r"_s(\d{4})(\d{3})(\d{2})(\d{2})(\d{2})(\d)", clave)
    return (datetime(int(m.group(1)), 1, 1, int(m.group(3)), int(m.group(4)), int(m.group(5)), tzinfo=timezone.utc)
            + timedelta(days=int(m.group(2)) - 1, milliseconds=100 * int(m.group(6))))


def claves(bk, producto, filtro, t0, t1):
    hs, t = [], t0.replace(minute=0, second=0, microsecond=0)
    while t <= t1:
        hs.append(t); t += timedelta(hours=1)
    res = []
    for h in hs:
        pre = f"{producto}/{h:%Y}/{h.timetuple().tm_yday:03d}/{h:%H}/"
        res += [k for k in listar(bk, pre) if filtro in k and k.endswith(".nc") and t0 <= t_inicio(k) <= t1]
    return sorted(res, key=t_inicio)


def _esc(ds, crudo):
    a = ds.attrs
    v = np.asarray(crudo).astype(np.float64)
    malo = np.zeros(v.shape, bool)
    if "_FillValue" in a:
        malo |= np.asarray(crudo) == np.asarray(a["_FillValue"]).ravel()[0]
    v = v * float(np.asarray(a.get("scale_factor", 1.0)).ravel()[0]) + float(np.asarray(a.get("add_offset", 0.0)).ravel()[0])
    v[malo] = np.nan
    return v


def dist_km(lat1, lon1, lat2, lon2):
    p = np.radians
    a = np.sin(p(lat2 - lat1) / 2) ** 2 + np.cos(p(lat1)) * np.cos(p(lat2)) * np.sin(p(lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * np.arcsin(np.sqrt(a))


# ------------------------------------------------------------------ IR
def leer_ir(bk, clave, lat, lon, caja=60, recorte=110):
    """Temperatura de brillo (°C) alrededor del punto: estadísticas en R1 y un recorte para la lámina."""
    import fsspec
    import h5py
    from pyproj import Proj
    url = f"https://{bk}.s3.amazonaws.com/{clave}"
    for intento in range(3):
        try:
            f = fsspec.open(url, "rb", block_size=2 ** 20, cache_type="blockcache", headers=CAB).open()
            h = h5py.File(f, "r")
            p = h["goes_imager_projection"].attrs
            g = lambda k: float(np.asarray(p[k]).ravel()[0])  # noqa: E731
            H = g("perspective_point_height")
            pr = Proj(proj="geos", h=H, lon_0=g("longitude_of_projection_origin"), a=g("semi_major_axis"),
                      b=g("semi_minor_axis"), sweep="x")
            x = _esc(h["x"], h["x"][:]); y = _esc(h["y"], h["y"][:])
            X, Y = pr(lon, lat)
            c = int(round((X / H - x[0]) / (x[1] - x[0]))); r = int(round((Y / H - y[0]) / (y[1] - y[0])))
            n = max(caja, recorte)
            r0, r1, c0, c1 = max(0, r - n), r + n + 1, max(0, c - n), c + n + 1
            T = _esc(h["CMI"], h["CMI"][r0:r1, c0:c1]) - 273.15
            h.close(); f.close()
            XX, YY = np.meshgrid(x[c0:c1] * H, y[r0:r1] * H)
            LO, LA = pr(XX, YY, inverse=True)
            LO = np.where(np.abs(LO) > 360, np.nan, LO); LA = np.where(np.abs(LA) > 90, np.nan, LA)
            d = dist_km(lat, lon, LA, LO)
            v = T[(d <= R1) & np.isfinite(T)]
            return {"t": t_inicio(clave), "min": float(np.min(v)) if v.size else None,
                    "p10": float(np.percentile(v, 10)) if v.size else None,
                    "frac_bajo_0": float(np.mean(v < 0)) if v.size else None,
                    "recorte": (T, LA, LO)}
        except Exception as e:
            if intento == 2:
                log("    IR sin datos", clave.split("/")[-1][:60], repr(e)[:120])
                return None
            time.sleep(3)


# ------------------------------------------------------------------ GLM
def leer_glm(bk, clave, lat, lon):
    import h5py
    for intento in range(3):
        try:
            r = S.get(f"https://{bk}.s3.amazonaws.com/{clave}", timeout=60)
            r.raise_for_status()
            with h5py.File(io.BytesIO(r.content), "r") as h:
                if "flash_lat" not in h or h["flash_lat"].shape[0] == 0:
                    return t_inicio(clave), 0, 0
                la = _esc(h["flash_lat"], h["flash_lat"][:]); lo = _esc(h["flash_lon"], h["flash_lon"][:])
            d = dist_km(lat, lon, la, lo)
            return t_inicio(clave), int((d <= R1).sum()), int((d <= R2).sum())
        except Exception:
            if intento == 2:
                return t_inicio(clave), None, None
            time.sleep(2)


# ------------------------------------------------------------------ tasas de enfriamiento
def tasas(serie, t_ev, campo="min"):
    """Máximo enfriamiento (°C por 15 min, el valor más negativo) entre barridos consecutivos en los 60 min previos."""
    pts = [(s["t"], s[campo]) for s in serie if s.get(campo) is not None]
    peor = None
    for (ta, va), (tb, vb) in zip(pts, pts[1:]):
        dt = (tb - ta).total_seconds() / 60
        if dt <= 0 or dt > 21 or tb < t_ev - timedelta(minutes=60) or ta > t_ev + timedelta(minutes=5):
            continue
        tasa = (vb - va) / dt * 15
        if peor is None or tasa < peor:
            peor = tasa
    return None if peor is None else round(peor, 1)


def lamina(caso, serie, glm, t_ev, ruta):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import LinearSegmentedColormap
    cerca = min((s for s in serie if s.get("recorte")), key=lambda s: abs((s["t"] - t_ev).total_seconds()), default=None)
    fig = plt.figure(figsize=(12, 5.2), dpi=110)
    ax1 = fig.add_axes([0.04, 0.1, 0.38, 0.8]); ax2 = fig.add_axes([0.52, 0.14, 0.44, 0.72])
    cmap = LinearSegmentedColormap.from_list("ir", ["#2b2b2b", "#bdbdbd", "#ffffff", "#00cce3", "#0073b2", "#00ea0a",
                                                    "#ffe600", "#ff3300", "#800000", "#e566bc"])
    if cerca:
        T, LA, LO = cerca["recorte"]
        im = ax1.pcolormesh(LO, LA, T, cmap=cmap, vmin=-70, vmax=20, shading="auto")
        ang = np.linspace(0, 2 * np.pi, 120)
        ax1.plot(caso["lon"] + R1 / (111.32 * np.cos(np.radians(caso["lat"]))) * np.cos(ang),
                 caso["lat"] + R1 / 110.57 * np.sin(ang), color="k", lw=1.2)
        ax1.plot(caso["lon"], caso["lat"], marker="*", color="red", ms=14, mec="k")
        ax1.set_title(f"IR canal 13 · {cerca['t']:%Y-%m-%d %H:%M} UTC", fontsize=10)
        fig.colorbar(im, ax=ax1, fraction=0.04, pad=0.02, label="°C")
        ax1.set_aspect(1 / np.cos(np.radians(caso["lat"])))
    else:
        ax1.text(0.5, 0.5, "sin imagen", ha="center", transform=ax1.transAxes)
    tt = [(s["t"] - t_ev).total_seconds() / 60 for s in serie]
    ax2.plot(tt, [s["min"] for s in serie], "o-", color="#c0392b", label="mínimo en 25 km")
    ax2.plot(tt, [s["p10"] for s in serie], "s--", color="#2c3e50", ms=4, label="percentil 10")
    for y, txt in ((0, "0 °C"), (-20, "−20 °C"), (-40, "−40 °C")):
        ax2.axhline(y, color="0.75", lw=0.8)
    ax2.axvline(0, color="red", lw=1.5); ax2.text(1, ax2.get_ylim()[1] if serie else 0, " tromba", color="red", va="top")
    ax2.invert_yaxis(); ax2.set_xlabel("minutos respecto de la tromba"); ax2.set_ylabel("temperatura de brillo (°C)")
    ax2.grid(alpha=0.3); ax2.legend(loc="lower left", fontsize=8)
    if glm:
        ax3 = ax2.twinx()
        g = [(t, n) for t, n, _ in glm if n is not None]
        if g:
            bins = np.arange(-GLM_ANTES, GLM_DESPUES + 1, 5)
            ax3.hist([(t - t_ev).total_seconds() / 60 for t, n in g for _ in range(n)], bins=bins, color="#f1c40f", alpha=0.6)
        ax3.set_ylabel("destellos GLM a 25 km (cada 5 min)", color="#b7950b")
    fig.suptitle(f"{caso['id']} · {caso['lugar']} ({caso['region']}) · {caso['local']:%Y-%m-%d %H:%M} hora local "
                 f"= {t_ev:%H:%M} UTC · hora {caso['exactitud']}", fontsize=11)
    fig.savefig(ruta); plt.close(fig)


# ------------------------------------------------------------------ un caso
def procesar(e, salida):
    t_ev, loc, exact = hora_utc(e)
    bk = bucket(t_ev)
    sat = "GOES-19" if bk.endswith("19") else "GOES-16"
    base = {"id": e["id"], "fecha": e["fecha"], "hora_catalogo": e.get("hora"), "lugar": e.get("lugar"),
            "region": e.get("region"), "lat": e["lat"], "lon": e["lon"], "nivel": e.get("nivel"),
            "utc": t_ev.strftime("%Y-%m-%dT%H:%MZ"), "exactitud": exact, "satelite": sat}
    try:
        ks = claves(bk, "ABI-L2-CMIPF", "C13_", t_ev - timedelta(minutes=ANTES), t_ev + timedelta(minutes=DESPUES))
    except Exception as ex:
        log(f"  {e['id']}: no se pudo listar IR {ex!r}"[:200]); ks = []
    serie = [s for s in (leer_ir(bk, k, e["lat"], e["lon"]) for k in ks) if s]
    try:
        kg = claves(bk, "GLM-L2-LCFA", "GLM", t_ev - timedelta(minutes=GLM_ANTES), t_ev + timedelta(minutes=GLM_DESPUES))
    except Exception:
        kg = []
    with ThreadPoolExecutor(12) as ex:
        glm = list(ex.map(lambda k: leer_glm(bk, k, e["lat"], e["lon"]), kg))
    previa = [s for s in serie if s["t"] <= t_ev + timedelta(minutes=5)]
    cerca = min(serie, key=lambda s: abs((s["t"] - t_ev).total_seconds()), default=None)
    bajo0 = next((s["t"] for s in serie if s["min"] is not None and s["min"] < 0), None)
    g_ok = [x for x in glm if x[1] is not None]
    res = {**base, "barridos": len(serie), "archivos_glm": len(g_ok),
           "t_min_evento": None if not cerca else round(cerca["min"], 1),
           "p10_evento": None if not cerca else round(cerca["p10"], 1),
           "t_min_2h": None if not previa else round(min(s["min"] for s in previa if s["min"] is not None), 1),
           "enfr_max_min": tasas(serie, t_ev, "min"), "enfr_max_p10": tasas(serie, t_ev, "p10"),
           "min_antes_bajo_0": None if not bajo0 else round((t_ev - bajo0).total_seconds() / 60),
           "glm_25km": sum(x[1] for x in g_ok) if g_ok else None, "glm_50km": sum(x[2] for x in g_ok) if g_ok else None,
           "glm_25km_previo": sum(x[1] for x in g_ok if x[0] <= t_ev) if g_ok else None,
           "serie": [{"t": s["t"].strftime("%Y-%m-%dT%H:%M:%SZ"), "min": None if s["min"] is None else round(s["min"], 1),
                      "p10": None if s["p10"] is None else round(s["p10"], 1)} for s in serie]}
    try:
        lamina({**base, "local": loc}, serie, glm, t_ev, salida / "laminas" / f"{e['id']}.png")
    except Exception as ex:
        log("  lámina:", repr(ex)[:150])
    log(f"  {e['id']} {res['utc']} {sat}: {len(serie)} barridos, mín {res['t_min_evento']} °C, "
        f"enfriamiento máx {res['enfr_max_min']} °C/15 min, GLM 25 km {res['glm_25km']}")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--caso")
    ap.add_argument("--salida", default=str(RAIZ / "calibracion" / "resultados_goes"))
    a = ap.parse_args()
    salida = Path(a.salida); (salida / "laminas").mkdir(parents=True, exist_ok=True)
    ev = json.loads((RAIZ / "data" / "trombas_eventos.json").read_text())["eventos"]
    casos = [e for e in ev if e.get("lat") is not None and e.get("lon") is not None and hora_utc(e)[0]
             and hora_utc(e)[0] >= datetime(2017, 3, 1, tzinfo=timezone.utc)]
    if a.caso:
        casos = [e for e in casos if e["id"] == a.caso]
    log(f"{len(casos)} casos con hora y posición desde marzo de 2017")
    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(lambda e: procesar(e, salida), casos))
    res.sort(key=lambda r: r["utc"])
    (salida / "casos.json").write_text(json.dumps({"generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
                                                   "radio_km": R1, "casos": res}, ensure_ascii=False, indent=1))
    cols = [k for k in res[0] if k != "serie"] if res else []
    with (salida / "resumen.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore"); w.writeheader(); w.writerows(res)
    log("Listo:", salida)


if __name__ == "__main__":
    main()
