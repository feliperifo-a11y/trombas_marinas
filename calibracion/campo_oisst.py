#!/usr/bin/env python3
"""Guarda el campo OISST v2.1 (TSM y anomalía) de las fechas pedidas en una caja, como npz, para forzar el WRF.
Uso: python calibracion/campo_oisst.py --fechas 2026-12-24,2026-12-25 --caja -92,-60,-62,-10 --id COLIUMO"""
import argparse, io
from datetime import datetime
from pathlib import Path
import numpy as np, requests, h5py
NCEI = "https://www.ncei.noaa.gov/data/sea-surface-temperature-optimum-interpolation/v2.1/access/avhrr"
CAB = {"User-Agent": "MeteoIA/1.0 (meteoia.cl; reanalisis de trombas)"}
a = argparse.ArgumentParser(); a.add_argument("--fechas", required=True); a.add_argument("--caja", required=True); a.add_argument("--id", required=True)
o = a.parse_args(); W, E, S, N = [float(x) for x in o.caja.split(",")]
out = {}
for f in o.fechas.split(","):
    d = datetime.strptime(f, "%Y-%m-%d")
    for suf in ("", "_preliminary"):
        r = requests.get(f"{NCEI}/{d:%Y%m}/oisst-avhrr-v02r01.{d:%Y%m%d}{suf}.nc", headers=CAB, timeout=120)
        if r.status_code == 200:
            with h5py.File(io.BytesIO(r.content), "r") as h:
                lat = h["lat"][:]; lon = h["lon"][:]; lon = np.where(lon > 180, lon - 360, lon)
                i = (lat >= S) & (lat <= N); j = (lon >= W) & (lon <= E); oj = np.argsort(lon[j])
                for v in ("sst", "anom"):
                    x = h[v][0, 0][:, j][i][:, oj].astype(np.float32)
                    fv = float(np.ravel(h[v].attrs["_FillValue"])[0]); sf = float(np.ravel(h[v].attrs.get("scale_factor", [1]))[0]); ao = float(np.ravel(h[v].attrs.get("add_offset", [0]))[0])
                    x = np.where(x == fv, np.nan, x * sf + ao); out[f"{v}_{d:%Y%m%d}"] = x
                out["lat"] = lat[i].astype(np.float32); out["lon"] = lon[j][oj].astype(np.float32); out[f"version_{d:%Y%m%d}"] = np.array("preliminar" if suf else "final")
            print("ok", f, suf); break
    else:
        print("sin archivo", f)
Path("calibracion/resultados").mkdir(parents=True, exist_ok=True)
np.savez_compressed(f"calibracion/resultados/oisst_campo_{o.id}.npz", **out)
