#!/usr/bin/env python3
"""Reanálisis de un caso puntual de tromba: topes nubosos GOES (canal 13) y ambiente del modelo en el punto.

Pensado para reportes nuevos que no están (o no están aún) en el catálogo, como una observación SHIP.
  · Serie de barridos de disco completo cada --paso minutos entre --desde y --hasta (UTC), con las mismas
    estadísticas del reanálisis de trombas (goes_trombas.py): T mínima, percentil 5, mediana, desviación estándar y
    fracciones bajo −20/−30/−40 °C en 25 y 50 km, y si en ese barrido se cumple T mín ≤ −40 °C con DE ≥ 10 °C.
  · Controles: la misma ventana (día y horas) en otros años, cada 30 min, para ver qué tan raro es el valor.
  · Recortes de temperatura de brillo (±--caja grados) en los instantes de --mapas, guardados como .npz.
  · Ambiente del modelo en el punto (Open-Meteo, pronóstico histórico ECMWF IFS 0,25° y GFS): temperatura en
    850/700/500 hPa, CAPE, índice de levantamiento, viento en superficie y altura, isoterma 0 °C; y temperatura del
    mar (Open-Meteo Marine). Se usa mientras ERA5 no esté disponible para la fecha.
Uso: python calibracion/caso_puntual.py --id CCAL-20261217 --lat -46.157 --lon -75.752 \
        --desde 2026-12-16T18:00 --hasta 2026-12-17T04:00 --mapas 2026-12-16T21:40,2026-12-17T00:00,2026-12-17T00:40
"""
import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import goes_trombas as G  # noqa: E402

SALIDA = G.SALIDA


def dt(s):
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc)


def recorte(t, lat0, lon0, caja, canal=13):
    """Temperatura de brillo (°C), latitud y longitud de los píxeles en ±caja grados del punto, del barrido más cercano."""
    import fsspec
    import h5py
    from pyproj import Proj
    k, bkt = G.barrido_cercano(t, canal=canal)
    if not k:
        return None
    f = fsspec.open(f"https://{bkt}.s3.amazonaws.com/{k}", "rb", block_size=2 ** 20, cache_type="blockcache", headers=G.CAB).open()
    with h5py.File(f, "r") as h:
        p = h["goes_imager_projection"].attrs
        g = lambda kk: float(np.asarray(p[kk]).ravel()[0])  # noqa: E731
        H = g("perspective_point_height")
        sw = p.get("sweep_angle_axis", b"x"); sw = sw.decode() if isinstance(sw, bytes) else str(sw)
        proj = Proj(proj="geos", h=H, lon_0=g("longitude_of_projection_origin"), a=g("semi_major_axis"), b=g("semi_minor_axis"), sweep=sw)
        x = G._escalar(h["x"], h["x"][:]).astype(np.float64); y = G._escalar(h["y"], h["y"][:]).astype(np.float64)
        la = np.linspace(lat0 - caja, lat0 + caja, 9); lo = np.linspace(lon0 - caja * 1.4, lon0 + caja * 1.4, 9)
        LO, LA = np.meshgrid(lo, la)
        X, Y = proj(LO, LA)
        col = (np.asarray(X) / H - x[0]) / (x[1] - x[0]); fil = (np.asarray(Y) / H - y[0]) / (y[1] - y[0])
        r0, r1 = int(fil.min()) - 2, int(np.ceil(fil.max())) + 3; c0, c1 = int(col.min()) - 2, int(np.ceil(col.max())) + 3
        V = G._escalar(h["CMI"], h["CMI"][r0:r1, c0:c1]) - (273.15 if canal >= 7 else 0.0)
        XX, YY = np.meshgrid(x[c0:c1] * H, y[r0:r1] * H)
        plon, plat = proj(XX, YY, inverse=True)
    return {"barrido": G.inicio(k).strftime("%Y-%m-%dT%H:%MZ"), "satelite": bkt.replace("noaa-goes", "GOES-"),
            "T": V.astype(np.float16), "lat": np.asarray(plat, np.float32), "lon": np.asarray(plon, np.float32)}


def medir(t, lat, lon):
    r = G.medir(t, lat, lon)
    return {"t": t.strftime("%Y-%m-%dT%H:%MZ"), **r}


def ambiente(lat, lon, d0, d1):
    niveles = ["temperature_850hPa", "temperature_700hPa", "temperature_500hPa", "wind_speed_850hPa", "wind_direction_850hPa",
               "wind_speed_500hPa", "wind_direction_500hPa", "relative_humidity_850hPa", "geopotential_height_500hPa"]
    sup = ["temperature_2m", "dew_point_2m", "pressure_msl", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m",
           "cape", "lifted_index", "convective_inhibition", "freezing_level_height", "boundary_layer_height", "precipitation", "showers", "cloud_cover_low"]
    out = {}
    niv_gfs = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300]
    niv_ifs = [1000, 925, 850, 700, 600, 500, 400, 300]
    for modelo, nivs in (("gfs_seamless", niv_gfs), ("ecmwf_ifs025", niv_ifs)):
        try:
            vs = [f"{v}_{n}hPa" for n in nivs for v in ("temperature", "relative_humidity", "wind_speed", "wind_direction", "geopotential_height")]
            r = requests.get("https://historical-forecast-api.open-meteo.com/v1/forecast", timeout=90, headers=G.CAB, params={
                "latitude": lat, "longitude": lon, "start_date": d0, "end_date": d1, "hourly": ",".join(vs + ["surface_pressure", "temperature_2m", "dew_point_2m", "wind_speed_10m", "wind_direction_10m"]),
                "models": modelo, "timezone": "UTC", "wind_speed_unit": "ms"})
            r.raise_for_status()
            out["perfil_" + modelo] = {"niveles": nivs, **r.json().get("hourly", {})}
        except Exception as e:  # noqa: BLE001
            out["perfil_" + modelo] = {"error": f"{type(e).__name__}: {str(e)[:150]}"}
    for modelo in ("ecmwf_ifs025", "gfs_seamless"):
        try:
            r = requests.get("https://historical-forecast-api.open-meteo.com/v1/forecast", timeout=60, headers=G.CAB, params={
                "latitude": lat, "longitude": lon, "start_date": d0, "end_date": d1, "hourly": ",".join(sup + niveles),
                "models": modelo, "timezone": "UTC", "wind_speed_unit": "kn"})
            r.raise_for_status()
            out[modelo] = r.json().get("hourly")
        except Exception as e:  # noqa: BLE001
            out[modelo] = {"error": f"{type(e).__name__}: {str(e)[:150]}"}
    try:
        r = requests.get("https://marine-api.open-meteo.com/v1/marine", timeout=60, headers=G.CAB, params={
            "latitude": lat, "longitude": lon, "start_date": d0, "end_date": d1,
            "hourly": "sea_surface_temperature,wave_height,wave_period,swell_wave_height,swell_wave_direction", "timezone": "UTC"})
        r.raise_for_status()
        out["marino"] = r.json().get("hourly")
    except Exception as e:  # noqa: BLE001
        out["marino"] = {"error": f"{type(e).__name__}: {str(e)[:150]}"}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", required=True)
    ap.add_argument("--lat", type=float, required=True)
    ap.add_argument("--lon", type=float, required=True)
    ap.add_argument("--desde", required=True)
    ap.add_argument("--hasta", required=True)
    ap.add_argument("--paso", type=int, default=10)
    ap.add_argument("--mapas", default="")
    ap.add_argument("--caja", type=float, default=2.5)
    ap.add_argument("--mapas-vis", default="", help="instantes UTC para recortes del canal 2 (visible, 0,5 km)")
    ap.add_argument("--caja-vis", type=float, default=0.8)
    ap.add_argument("--anios-control", default="2018-2025")
    ap.add_argument("--hilos", type=int, default=8)
    a = ap.parse_args()
    SALIDA.mkdir(parents=True, exist_ok=True)
    t0, t1 = dt(a.desde), dt(a.hasta)
    tiempos = []
    t = t0
    while t <= t1:
        tiempos.append(t); t += timedelta(minutes=a.paso)
    y0, y1 = (int(v) for v in a.anios_control.split("-"))
    ctrl = []
    for anio in range(y0, y1 + 1):
        t = t0
        while t <= t1:
            ctrl.append((anio, t.replace(year=anio + (t.year - t0.year)))); t += timedelta(minutes=30)
    with ThreadPoolExecutor(a.hilos) as pool:
        serie = list(pool.map(lambda tt: medir(tt, a.lat, a.lon), tiempos))
        cres = list(pool.map(lambda x: {"anio": x[0], **medir(x[1], a.lat, a.lon)}, ctrl))
    for m in serie + cres:
        e = m.get("50")
        m["cumple_40_10"] = bool(e and e["tmin"] <= -40 and e["std"] >= 10)
    mapas = {}
    for s in [x for x in a.mapas.split(",") if x]:
        try:
            r = recorte(dt(s), a.lat, a.lon, a.caja)
            if r:
                nombre = f"caso_{a.id}_{dt(s):%Y%m%d%H%M}.npz"
                np.savez_compressed(SALIDA / nombre, T=r["T"], lat=r["lat"], lon=r["lon"])
                mapas[s] = {"archivo": nombre, "barrido": r["barrido"], "satelite": r["satelite"]}
        except Exception as e:  # noqa: BLE001
            mapas[s] = {"error": f"{type(e).__name__}: {str(e)[:150]}"}
    for s in [x for x in a.mapas_vis.split(",") if x]:
        try:
            r = recorte(dt(s), a.lat, a.lon, a.caja_vis, canal=2)
            if r:
                nombre = f"caso_{a.id}_vis_{dt(s):%Y%m%d%H%M}.npz"
                np.savez_compressed(SALIDA / nombre, R=r["T"], lat=r["lat"], lon=r["lon"])
                mapas["vis " + s] = {"archivo": nombre, "barrido": r["barrido"], "satelite": r["satelite"], "canal": 2}
        except Exception as e:  # noqa: BLE001
            mapas["vis " + s] = {"error": f"{type(e).__name__}: {str(e)[:150]}"}
    amb = ambiente(a.lat, a.lon, (t0 - timedelta(hours=12)).date().isoformat(), (t1 + timedelta(hours=12)).date().isoformat())
    out = {"id": a.id, "lat": a.lat, "lon": a.lon, "desde": a.desde, "hasta": a.hasta, "paso_min": a.paso,
           "generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "serie": serie, "controles": cres,
           "mapas": mapas, "ambiente": amb}
    (SALIDA / f"caso_{a.id}.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    ok = [m for m in serie if m.get("50")]
    print(f"{len(ok)}/{len(serie)} barridos · cumplen {sum(m['cumple_40_10'] for m in ok)} · "
          f"controles {sum(1 for m in cres if m.get('50'))} · mapas {list(mapas)}")
    for m in ok:
        e = m["50"]
        print(m["t"], m.get("barrido"), "tmin", e["tmin"], "de", e["std"], "f40", e["f40"], "*" if m["cumple_40_10"] else "")


if __name__ == "__main__":
    main()
