#!/usr/bin/env python3
"""Cartas sinópticas del GFS 0,25° para un caso de tromba (análisis y plazos cortos).

Baja solo los campos necesarios del archivo público del GFS en AWS (noaa-gfs-bdp-pds), con lecturas por rango
de bytes según el índice .idx, y dibuja cuatro paneles por plazo:
  a) presión a nivel del mar y espesor 1000–500 hPa;
  b) altura geopotencial y temperatura en 500 hPa;
  c) temperatura y viento en 850 hPa;
  d) tasa de precipitación media (plazos > 0) o CAPE de superficie (análisis), con la presión a nivel del mar.
Uso:  python calibracion/cartas_gfs.py --ciclo 2026122512 --plazos 0,3 --lat -36.52 --lon -72.92 --id PINGUERAL-20261225
"""
import argparse
import io
import re
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import requests
import pygrib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import cartopy.crs as ccrs
import cartopy.feature as cfeature

BASE = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
SAL = Path(__file__).resolve().parent / "resultados"
CAMPOS = [r":PRMSL:mean sea level:", r":HGT:500 mb:", r":TMP:500 mb:", r":HGT:1000 mb:", r":TMP:850 mb:",
          r":UGRD:850 mb:", r":VGRD:850 mb:", r":PRATE:surface:\d+-\d+ hour ave", r":CAPE:surface:"]
CAJA = (-84, -66, -46, -29)   # O, E, S, N


def bajar(ciclo, f):
    d, h = ciclo[:8], ciclo[8:]
    url = f"{BASE}/gfs.{d}/{h}/atmos/gfs.t{h}z.pgrb2.0p25.f{f:03d}"
    idx = requests.get(url + ".idx", timeout=60); idx.raise_for_status()
    ls = idx.text.strip().split("\n")
    partes = []
    for k, l in enumerate(ls):
        if any(re.search(p, l) for p in CAMPOS):
            ini = int(l.split(":")[1])
            fin = int(ls[k + 1].split(":")[1]) - 1 if k + 1 < len(ls) else ""
            r = requests.get(url, headers={"Range": f"bytes={ini}-{fin}"}, timeout=120); r.raise_for_status()
            partes.append(r.content)
    return b"".join(partes)


def leer(datos):
    tmp = Path("/tmp/gfs_caso.grb2"); tmp.write_bytes(datos)
    g = pygrib.open(str(tmp)); out = {}
    for m in g:
        clave = f"{m.shortName}_{m.level}" if m.typeOfLevel == "isobaricInhPa" else m.shortName
        if m.shortName == "prmsl": clave = "prmsl"
        v, la, lo = m.data(lat1=CAJA[2] - 1, lat2=CAJA[3] + 1, lon1=360 + CAJA[0] - 1, lon2=360 + CAJA[1] + 1)
        out[clave] = v; out["lat"], out["lon"] = la, lo - 360
    return out


def carta(D, valida, titulo_base, pto, archivo):
    pc = ccrs.PlateCarree()
    fig, axs = plt.subplots(2, 2, figsize=(11, 12), subplot_kw={"projection": pc})
    lo, la = D["lon"], D["lat"]
    slp = D["prmsl"] / 100.0
    def base(ax, t):
        ax.set_extent(CAJA, pc); ax.coastlines("50m", lw=0.6); ax.add_feature(cfeature.BORDERS, lw=0.4)
        gl = ax.gridlines(draw_labels=True, lw=0.3, color="gray", alpha=0.5); gl.top_labels = gl.right_labels = False
        ax.plot(pto[1], pto[0], marker="*", ms=13, mfc="red", mec="k", transform=pc, zorder=9)
        ax.set_title(t, fontsize=10)
    # a) SLP y espesor
    ax = axs[0, 0]; base(ax, "a) Presión a nivel del mar (hPa) y espesor 1000–500 hPa (dam)")
    esp = (D["gh_500"] - D["gh_1000"]) / 10.0
    cf = ax.contourf(lo, la, esp, levels=np.arange(516, 577, 3), cmap="RdYlBu_r", extend="both", transform=pc)
    plt.colorbar(cf, ax=ax, shrink=0.75, label="dam")
    cs = ax.contour(lo, la, slp, levels=np.arange(960, 1041, 2), colors="k", linewidths=0.7, transform=pc)
    ax.clabel(cs, fmt="%d", fontsize=7)
    # b) 500 hPa
    ax = axs[0, 1]; base(ax, "b) 500 hPa: altura (dam) y temperatura (°C)")
    cf = ax.contourf(lo, la, D["t_500"] - 273.15, levels=np.arange(-36, -7, 1.5), cmap="coolwarm", extend="both", transform=pc)
    plt.colorbar(cf, ax=ax, shrink=0.75, label="°C")
    cs = ax.contour(lo, la, D["gh_500"] / 10.0, levels=np.arange(500, 600, 4), colors="k", linewidths=0.8, transform=pc)
    ax.clabel(cs, fmt="%d", fontsize=7)
    # c) 850 hPa
    ax = axs[1, 0]; base(ax, "c) 850 hPa: temperatura (°C) y viento (kt)")
    cf = ax.contourf(lo, la, D["t_850"] - 273.15, levels=np.arange(-6, 19, 1), cmap="RdYlBu_r", extend="both", transform=pc)
    plt.colorbar(cf, ax=ax, shrink=0.75, label="°C")
    s = 6
    ax.barbs(lo[::s, ::s], la[::s, ::s], D["u_850"][::s, ::s] * 1.943844, D["v_850"][::s, ::s] * 1.943844,
             length=5, lw=0.5, transform=pc)
    # d) precipitación o CAPE
    ax = axs[1, 1]
    if "prate" in D:
        base(ax, "d) Precipitación media (mm/h) y presión a nivel del mar (hPa)")
        cf = ax.contourf(lo, la, D["prate"] * 3600, levels=[0.1, 0.5, 1, 2, 3, 5, 8, 12, 20], cmap="YlGnBu", extend="max", transform=pc)
        plt.colorbar(cf, ax=ax, shrink=0.75, label="mm/h")
    else:
        base(ax, "d) CAPE de superficie (J/kg) y presión a nivel del mar (hPa)")
        cf = ax.contourf(lo, la, D["cape"], levels=[25, 50, 100, 200, 300, 500, 750, 1000, 1500], cmap="YlOrRd", extend="max", transform=pc)
        plt.colorbar(cf, ax=ax, shrink=0.75, label="J/kg")
    cs = ax.contour(lo, la, slp, levels=np.arange(960, 1041, 2), colors="k", linewidths=0.6, transform=pc)
    ax.clabel(cs, fmt="%d", fontsize=7)
    fig.suptitle(f"{titulo_base} · válido {valida:%d-%m-%Y %H:%M} UTC ({(valida - timedelta(hours=3)):%H:%M} hora de Chile)", fontsize=12)
    fig.tight_layout(); fig.savefig(archivo, dpi=130); plt.close(fig)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--ciclo", required=True); a.add_argument("--plazos", default="0")
    a.add_argument("--lat", type=float, required=True); a.add_argument("--lon", type=float, required=True)
    a.add_argument("--id", required=True)
    o = a.parse_args()
    SAL.mkdir(parents=True, exist_ok=True)
    t0 = datetime.strptime(o.ciclo, "%Y%m%d%H")
    for f in [int(x) for x in o.plazos.split(",") if x.strip()]:
        D = leer(bajar(o.ciclo, f))
        val = t0 + timedelta(hours=f)
        tit = f"GFS 0,25° {'análisis' if f == 0 else f'pronóstico +{f} h'} del ciclo {t0:%d-%m %H} UTC"
        arch = SAL / f"cartas_gfs_{o.id}_{val:%Y%m%d%H}.png"
        carta(D, val, tit, (o.lat, o.lon), arch)
        print("escrito", arch, sorted(k for k in D if k not in ("lat", "lon")))


if __name__ == "__main__":
    main()
