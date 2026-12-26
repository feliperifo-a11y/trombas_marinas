#!/usr/bin/env python3
"""Temperatura superficial del mar (TSM) para un caso de tromba.

Fuentes (sin cuenta ni clave):
  · GOES-19/16 ABI L2 SSTF (2 km, horaria, solo cielo despejado): compuestos diarios por mediana de los píxeles de
    calidad buena (DQF = 0), leídos por rango de bytes desde el repositorio público de AWS.
  · NOAA OISST v2.1 (0,25°, diaria) y su anomalía respecto de 1971–2000 (climatología OI.v2), desde NCEI.
  · Temperatura en 850 hPa del análisis GFS 0,25° (AWS) para la diferencia mar–aire (TSM − T850).
Uso: python calibracion/tsm_caso.py --id PINGUERAL-20261225 --lat -36.52 --lon -72.92 --fecha 2026-12-25 --gfs 2026122512
"""
import argparse
import io
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import goes_trombas as G  # noqa: E402
import cartas_gfs as CG  # noqa: E402

SAL = Path(__file__).resolve().parent / "resultados"


def listar_sst(bkt, dia):
    pre = f"ABI-L2-SSTF/{dia:%Y}/{dia.timetuple().tm_yday:03d}/"
    out, tok = [], None
    while True:
        q = {"list-type": "2", "prefix": pre}
        if tok: q["continuation-token"] = tok
        r = requests.get(f"https://{bkt}.s3.amazonaws.com/", params=q, headers=G.CAB, timeout=60); r.raise_for_status()
        raiz = ElementTree.fromstring(r.content); ns = raiz.tag.split("}")[0].strip("{"); pre_ns = "{%s}" % ns
        out += [c.find(pre_ns + "Key").text for c in raiz.iter(pre_ns + "Contents") if c.find(pre_ns + "Key").text.endswith(".nc")]
        t = raiz.find(pre_ns + "NextContinuationToken")
        if t is None or not t.text: break
        tok = t.text
    return out


def recorte_sst(bkt, k, caja):
    import fsspec, h5py
    from pyproj import Proj
    f = fsspec.open(f"https://{bkt}.s3.amazonaws.com/{k}", "rb", block_size=2 ** 20, cache_type="blockcache", headers=G.CAB).open()
    with h5py.File(f, "r") as h:
        p = h["goes_imager_projection"].attrs
        g = lambda kk: float(np.asarray(p[kk]).ravel()[0])  # noqa: E731
        H = g("perspective_point_height")
        sw = p.get("sweep_angle_axis", b"x"); sw = sw.decode() if isinstance(sw, bytes) else str(sw)
        proj = Proj(proj="geos", h=H, lon_0=g("longitude_of_projection_origin"), a=g("semi_major_axis"), b=g("semi_minor_axis"), sweep=sw)
        x = G._escalar(h["x"], h["x"][:]).astype(np.float64); y = G._escalar(h["y"], h["y"][:]).astype(np.float64)
        LO, LA = np.meshgrid(np.linspace(caja[0], caja[1], 9), np.linspace(caja[2], caja[3], 9))
        X, Y = proj(LO, LA)
        col = (np.asarray(X) / H - x[0]) / (x[1] - x[0]); fil = (np.asarray(Y) / H - y[0]) / (y[1] - y[0])
        r0, r1 = int(fil.min()) - 2, int(np.ceil(fil.max())) + 3; c0, c1 = int(col.min()) - 2, int(np.ceil(col.max())) + 3
        V = G._escalar(h["SST"], h["SST"][r0:r1, c0:c1]).astype(np.float32) - 273.15
        Q = h["DQF"][r0:r1, c0:c1]
        V[(Q != 0) | ~np.isfinite(V) | (V < -3) | (V > 35)] = np.nan
        XX, YY = np.meshgrid(x[c0:c1] * H, y[r0:r1] * H)
        plon, plat = proj(XX, YY, inverse=True)
    return V, np.asarray(plat, np.float32), np.asarray(plon, np.float32)


def compuesto(dia, caja):
    bkt = G.bucket(dia.replace(tzinfo=timezone.utc) if dia.tzinfo is None else dia)
    ks = listar_sst(bkt, dia)
    pilas, lat, lon, n = [], None, None, 0
    for k in ks:
        try:
            V, la, lo = recorte_sst(bkt, k, caja)
        except Exception as e:  # noqa: BLE001
            print("  falla", k[-40:], e); continue
        if lat is None: lat, lon = la, lo
        if V.shape != lat.shape: continue
        pilas.append(V); n += 1
    if not pilas: return None
    A = np.stack(pilas)
    with np.errstate(all="ignore"):
        med = np.nanmedian(A, 0); cnt = np.isfinite(A).sum(0)
    return {"sst": med, "n": cnt, "lat": lat, "lon": lon, "archivos": n, "satelite": bkt.replace("noaa-goes", "GOES-")}


NCEI = "https://www.ncei.noaa.gov/data/sea-surface-temperature-optimum-interpolation/v2.1/access/avhrr"


def oisst(d0, d1, caja):
    """OISST v2.1 diaria (final o preliminar) desde NCEI: TSM y anomalía (base 1971–2000) en la caja."""
    import h5py
    res = {}
    d = datetime.strptime(d0, "%Y-%m-%d"); fin = datetime.strptime(d1, "%Y-%m-%d")
    while d <= fin:
        for suf in ("", "_preliminary"):
            url = f"{NCEI}/{d:%Y%m}/oisst-avhrr-v02r01.{d:%Y%m%d}{suf}.nc"
            r = requests.get(url, headers=G.CAB, timeout=120)
            if r.status_code == 200:
                with h5py.File(io.BytesIO(r.content), "r") as h:
                    lat = h["lat"][:]; lon = h["lon"][:]; lon = np.where(lon > 180, lon - 360, lon)
                    i = (lat >= caja[2]) & (lat <= caja[3]); j = (lon >= caja[0]) & (lon <= caja[1])
                    def campo(v):
                        x = h[v][0, 0][:, j][i].astype(np.float32)
                        fv = h[v].attrs.get("_FillValue"); sf = float(np.ravel(h[v].attrs.get("scale_factor", [1]))[0]); ao = float(np.ravel(h[v].attrs.get("add_offset", [0]))[0])
                        if fv is not None: x[x == float(np.ravel(fv)[0])] = np.nan
                        return x * sf + ao
                    o = np.argsort(lon[j])
                    res[d.strftime("%Y-%m-%d")] = {"lat": lat[i], "lon": lon[j][o], "sst": campo("sst")[:, o], "anom": campo("anom")[:, o],
                                                   "version": "preliminar" if suf else "final"}
                break
        else:
            print("OISST sin archivo para", d.date())
        d += timedelta(days=1)
    return res


def dist_km(lat, lon, p):
    return np.hypot((lat - p[0]) * 111.2, (lon - p[1]) * 111.2 * np.cos(np.radians(p[0])))


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--id", required=True); a.add_argument("--lat", type=float, required=True); a.add_argument("--lon", type=float, required=True)
    a.add_argument("--fecha", required=True); a.add_argument("--gfs", required=True)
    o = a.parse_args(); P = (o.lat, o.lon); SAL.mkdir(parents=True, exist_ok=True)
    f = datetime.strptime(o.fecha, "%Y-%m-%d")
    caja_g = (o.lon - 1.6, o.lon + 0.9, o.lat - 1.2, o.lat + 1.2)
    caja_o = (round(o.lon - 6, 2), round(o.lon + 1.5, 2), round(o.lat - 4, 2), round(o.lat + 4, 2))
    res = {"id": o.id, "punto": P, "goes": {}, "oisst": {}, "gfs": o.gfs}
    comps = {}
    for k in (2, 1, 0):
        dia = f - timedelta(days=k)
        c = compuesto(dia, caja_g)
        if c is None: continue
        comps[dia.strftime("%Y-%m-%d")] = c
        dd = dist_km(c["lat"], c["lon"], P); m = (dd <= 20) & np.isfinite(c["sst"])
        res["goes"][dia.strftime("%Y-%m-%d")] = {"archivos": c["archivos"], "pixeles_20km": int(m.sum()),
            "mediana_20km": round(float(np.median(c["sst"][m])), 2) if m.any() else None,
            "p10_p90_20km": [round(float(np.percentile(c["sst"][m], q)), 2) for q in (10, 90)] if m.sum() > 5 else None}
        print("GOES", dia.date(), res["goes"][dia.strftime("%Y-%m-%d")])
    O = oisst((f - timedelta(days=5)).strftime("%Y-%m-%d"), o.fecha, caja_o) or {}
    for d, v in sorted(O.items()):
        LA, LO = np.meshgrid(v["lat"], v["lon"], indexing="ij"); dd = dist_km(LA, LO, P); dd[~np.isfinite(v["sst"])] = 1e9
        i = np.unravel_index(dd.argmin(), dd.shape)
        res["oisst"][d] = {"sst": round(float(v["sst"][i]), 2), "anom": round(float(v["anom"][i]), 2), "celda": [float(LA[i]), float(LO[i])], "dist_km": round(float(dd[i]), 1), "version": v["version"]}
    print("OISST", res["oisst"])
    CG.CAMPOS = [r":TMP:850 mb:"]; CG.CAJA = (caja_o[0], caja_o[1], caja_o[2], caja_o[3])
    D = CG.leer(CG.bajar(o.gfs, 0)); T850 = D["t_850"] - 273.15; glat, glon = D["lat"], D["lon"]
    dd = dist_km(glat, glon, P); i = np.unravel_index(dd.argmin(), dd.shape); res["t850_punto"] = round(float(T850[i]), 2)
    for d, g in res["goes"].items():
        if g.get("mediana_20km") is not None: g["dT_sst_t850"] = round(g["mediana_20km"] - res["t850_punto"], 2)
    for d, v in res["oisst"].items(): v["dT_sst_t850"] = round(v["sst"] - res["t850_punto"], 2)
    # ---- figura ----
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    import cartopy.crs as ccrs, cartopy.feature as cfeature
    pc = ccrs.PlateCarree()
    dias = list(comps)[-2:]
    fig, axs = plt.subplots(2, 2, figsize=(11, 10.5), subplot_kw={"projection": pc})
    def base(ax, caja, t):
        ax.set_extent(caja, pc); ax.coastlines("10m", lw=0.7); ax.add_feature(cfeature.LAND, facecolor="#e8e4da", zorder=2)
        gl = ax.gridlines(draw_labels=True, lw=0.3, color="gray", alpha=0.5); gl.top_labels = gl.right_labels = False
        ax.plot(P[1], P[0], "*", ms=13, mfc="red", mec="k", transform=pc, zorder=9); ax.set_title(t, fontsize=10)
    vals = np.concatenate([comps[d]["sst"][np.isfinite(comps[d]["sst"])] for d in dias]) if dias else np.array([12, 18])
    vmin, vmax = np.floor(np.percentile(vals, 2)), np.ceil(np.percentile(vals, 98))
    for ax, d in zip(axs[0], dias):
        c = comps[d]; base(ax, caja_g, f"GOES SST {d} (mediana diaria, cielo despejado)")
        im = ax.pcolormesh(c["lon"], c["lat"], c["sst"], cmap="turbo", vmin=vmin, vmax=vmax, transform=pc, shading="auto")
        plt.colorbar(im, ax=ax, shrink=0.8, label="°C")
    dO = sorted(O)[-1] if O else None
    ax = axs[1, 0]
    if dO:
        v = O[dO]; base(ax, caja_o, f"OISST v2.1: anomalía {dO} (base 1971–2000)")
        im = ax.pcolormesh(v["lon"], v["lat"], v["anom"], cmap="RdBu_r", vmin=-3, vmax=3, transform=pc, shading="auto")
        cs = ax.contour(v["lon"], v["lat"], v["sst"], levels=np.arange(10, 22, 1), colors="k", linewidths=0.5, transform=pc); ax.clabel(cs, fmt="%d", fontsize=7)
        plt.colorbar(im, ax=ax, shrink=0.8, label="anomalía (°C); contornos: TSM")
        ax = axs[1, 1]; base(ax, caja_o, f"TSM (OISST {dO}) − T850 (GFS {o.gfs[6:8]}-{o.gfs[4:6]} {o.gfs[8:]} UTC)")
        from scipy.interpolate import RegularGridInterpolator
        it = RegularGridInterpolator((glat[:, 0][::-1], glon[0]), T850[::-1], bounds_error=False)
        LA, LO = np.meshgrid(v["lat"], v["lon"], indexing="ij")
        dT = v["sst"] - it(np.stack([LA, LO], -1))
        im = ax.pcolormesh(v["lon"], v["lat"], dT, cmap="YlOrRd", vmin=4, vmax=16, transform=pc, shading="auto")
        cs = ax.contour(v["lon"], v["lat"], dT, levels=[8, 10, 12, 13, 14], colors="k", linewidths=0.6, transform=pc); ax.clabel(cs, fmt="%d", fontsize=7)
        plt.colorbar(im, ax=ax, shrink=0.8, label="°C")
    fig.suptitle(f"Temperatura superficial del mar · {o.id}", fontsize=12); fig.tight_layout()
    fig.savefig(SAL / f"tsm_{o.id}.png", dpi=130); plt.close(fig)
    (SAL / f"tsm_{o.id}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1))
    if comps:   # compuestos GOES a 2 km, para forzar el WRF en bahías (tsm_satelital_wrf.py --goes)
        np.savez_compressed(SAL / f"goes_sst_{o.id}.npz", **{f"sst_{d.replace('-', '')}": c["sst"].astype(np.float32) for d, c in comps.items()},
                            **{f"n_{d.replace('-', '')}": c["n"].astype(np.int16) for d, c in comps.items()},
                            lat=next(iter(comps.values()))["lat"], lon=next(iter(comps.values()))["lon"])
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
