#!/usr/bin/env python3
"""Ambientes favorables a trombas y tornados desde el WRF propio de MeteoIA → trombas_wrf.json

Corre en el equipo que ejecuta el WRF (Mac mini M6), después de cada corrida diaria. Lee las salidas wrfout de los
dominios d01 (12 km, zonas III a VI) y d02 (3 km, nido de Chile), lleva cada columna de mar a los mismos niveles de
presión que usa scripts/trombas.py con el GFS y calcula los mismos índices con scripts/trombas_indices.py, igual
que scripts/trombas_monan.py con MONAN:
  - STP versión hemisferio sur (≤ −0,1) y ambiente HSLC (SHERBE ≥ 1 con cizalle > 18 m/s y CAPE bajo),
    según Marín et al. (2024, MWR 152; 2026, Atmos. Res. 344).
  - NST (umbral > 1), SPC/NWS, con la vorticidad relativa del primer nivel del modelo (−ζ en el HS), promediada
    sobre las celdas de mar en una ventana de ESCALA_ZETA_KM. El NST se calibró con mallas de 13 a 40 km; a 3 km
    la vorticidad del viento encajonado en canales y fiordos lo inflaba hasta ~70 junto a la costa.
  - Ingredientes del nomograma de Szilagyi: ΔT = TSM − T850, ΔZ = EL − LCL y viento en 850 hPa.
Mismo formato que data/trombas.json, con la columna "paso" (tamaño de la celda en grados). Donde existe d02 se usa
d02 y se descartan las celdas de d01. Se excluyen las celdas de mar a menos de BORDE puntos del contorno.
"Mar" es agua según XLAND (sin LAKEMASK) y dentro de una zona marítima de data/geo/metarea.json, para que lagunas
continentales (por ejemplo, Llancanelo en Mendoza) no se cuenten como celdas marinas.

Uso:
    python trombas_wrf.py DIRECTORIO_CORRIDA SALIDA.json [--cada 3]
Estimación automática y experimental: no constituye aviso.
"""
import argparse
import glob
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from netCDF4 import Dataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
import trombas_indices as ti  # noqa: E402
from trombas_monan import NIVELES, UMBRAL, MS_A_KT, a_presion, r  # noqa: E402
import zonas_geo  # noqa: E402
try:
    import indices_costa as ic  # noqa: E402
except Exception as e:  # sin el módulo se publica igual el resto
    ic = None; print(f"  (sin índices costeros completos: {e})")
try:
    import perfiles_puntos as pp  # noqa: E402
except Exception as _e:  # sin el módulo se publica igual el resto
    pp = None; print(f"  (sin perfiles por punto: {_e})")

VERSION = 2   # 2: máscara de mar con los polígonos de metarea.json y LAKEMASK (excluye lagunas y lagos)
BORDE = 6
ESCALA_ZETA_KM = 36.0
RD_CP = 287.04 / 1005.7


def fecha_de(nombre):
    m = re.search(r"wrfout_d0(\d)_(\d{4}-\d{2}-\d{2})_(\d{2}):(\d{2}):(\d{2})", nombre)
    return int(m[1]), datetime.strptime(f"{m[2]} {m[3]}", "%Y-%m-%d %H")


def destag(a, eje):
    s1 = [slice(None)] * a.ndim; s2 = [slice(None)] * a.ndim
    s1[eje] = slice(0, -1); s2[eje] = slice(1, None)
    return 0.5 * (a[tuple(s1)] + a[tuple(s2)])


def media_caja(a, mascara, n):
    """Media de a en una ventana n×n, solo con las celdas donde mascara es verdadera (bordes con lo que haya)."""
    if n <= 1:
        return a
    h = n // 2
    def suma(x):
        c = np.pad(x, ((h + 1, h), (h + 1, h))).cumsum(0).cumsum(1)
        return c[n:, n:] - c[:-n, n:] - c[n:, :-n] + c[:-n, :-n]
    w = mascara.astype(float)
    return suma(np.where(mascara, a, 0.0)) / np.maximum(suma(w), 1.0)


def leer(f):
    """Campos de un wrfout (un tiempo) en la malla de masa, con viento rotado a componentes geográficas."""
    d = Dataset(f); d.set_auto_mask(False)
    g = lambda v: np.asarray(d[v][0], float)  # noqa: E731
    lat, lon = g("XLAT"), g("XLONG")
    P = g("P") + g("PB")                                         # (K, J, I) Pa
    TH = g("T") + 300.0
    T = TH * (P / 1e5) ** RD_CP
    Q = np.maximum(g("QVAPOR"), 1e-8)
    e = Q * (P / 100.0) / (ti.EPS + Q)
    RH = np.clip(100.0 * e / ti.es_hpa(T), 0, 100)
    Z = destag((g("PH") + g("PHB")) / 9.81, 0)
    U, V = destag(g("U"), 2), destag(g("V"), 1)
    ca, sa = g("COSALPHA"), g("SINALPHA")
    Ue, Ve = U * ca - V * sa, V * ca + U * sa
    u10, v10 = g("U10"), g("V10")
    u10e, v10e = u10 * ca - v10 * sa, v10 * ca + u10 * sa
    dx, dy = float(d.DX), float(d.DY)
    mf = g("MAPFAC_M") if "MAPFAC_M" in d.variables else np.ones_like(lat)
    # Vorticidad relativa del primer nivel (invariante a la rotación de la malla)
    zeta = mf * (np.gradient(V[0], dx, axis=1) - np.gradient(U[0], dy, axis=0))
    n = int(round(ESCALA_ZETA_KM * 1000.0 / dx)) | 1                  # impar: 13 celdas a 3 km, 3 a 12 km
    agua = g("XLAND") > 1.5
    if "LAKEMASK" in d.variables:
        agua &= g("LAKEMASK") < 0.5
    zeta = media_caja(zeta, agua, n)
    out = dict(lat=lat, lon=lon, P=P, T=T, RH=RH, Z=Z, U=Ue, V=Ve, hgt=g("HGT"), psfc=g("PSFC"), t2=g("T2"),
               q2=np.maximum(g("Q2"), 1e-8), u10=u10e, v10=v10e, sst=g("SST") if "SST" in d.variables else g("TSK"),
               mar=agua, zeta=zeta, dx_km=dx / 1000.0)
    d.close()
    return out


def procesar(c, sel):
    """Índices en las celdas sel (máscara 2D) con trombas_indices.calcular."""
    K = c["P"].shape[0]
    tomar = lambda a: a.reshape(K, -1)[:, sel.ravel()].T if a.ndim == 3 else a.ravel()[sel.ravel()]  # noqa: E731
    P, T, RH, Z, U, V = (tomar(c[k]) for k in ("P", "T", "RH", "Z", "U", "V"))
    psfc, t2, q2 = tomar(c["psfc"]), tomar(c["t2"]), tomar(c["q2"])
    e2 = q2 * (psfc / 100.0) / (ti.EPS + q2)
    td2 = np.minimum(ti.td_de_w(ti.EPS * e2 / np.maximum(psfc / 100.0 - e2, 1e-3), psfc / 100.0), t2)
    p_obj = np.array(NIVELES, float) * 100.0
    gh, tt, rh, uu, vv = (a_presion(P, x, p_obj) for x in (Z, T, RH, U, V))
    q = ti.calcular(np.array(NIVELES, float), psfc / 100.0, tomar(c["hgt"]), t2, td2, tomar(c["u10"]), tomar(c["v10"]),
                    gh, tt, rh, uu, vv)
    q["nst"] = ti.nst(q["lr01"], q["mlcape3"], q["mlcin"], q["bwd06"], -tomar(c["zeta"]))
    q["dT"] = tomar(c["sst"]) - q["t850"]
    q["dZ"] = (q["el"] - q["mllcl"]) / 1000.0
    q["w850"] = np.hypot(q["u850"], q["v850"]) * MS_A_KT
    return q


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("corrida"); ap.add_argument("salida")
    ap.add_argument("--cada", type=int, default=3, help="horas entre plazos procesados")
    ap.add_argument("--archivo", default=None, help="carpeta del archivo comprimido por corrida (por defecto, junto a la corrida)")
    a = ap.parse_args()
    corrida, salida = Path(a.corrida), Path(a.salida)
    arch = sorted(glob.glob(str(corrida / "wrfout_d0*")))
    if not arch:
        raise SystemExit(f"No hay wrfout en {corrida}")
    por_t = {}
    for f in arch:
        dom, t = fecha_de(os.path.basename(f))
        por_t.setdefault(t, {})[dom] = f
    tiempos = sorted(por_t)
    t_ini = tiempos[0]
    pasos, caja_d02, mar_geo = [], None, {}
    exp, malla = None, None
    per = pp.Perfiles("wrf", t_ini.strftime("%Y-%m-%dT%HZ"), "WRF 4.8.1 ARW propio (MeteoIA), celda de 3 km (d02) o 12 km (d01)",
                      destino=salida.parent) if pp else None
    if ic is not None:
        try:
            exp = ic.Exportador("wrf", t_ini.strftime("%Y-%m-%dT%HZ"),
                                "WRF 4.8.1 ARW propio (MeteoIA), d02 3 km y d01 12 km llevados a la malla de 0,25°",
                                destino=salida.parent, archivo_dir=a.archivo or (corrida.parent / "archivo_indices"))
        except Exception as e:
            print(f"  (sin índices costeros completos: {e})")
    for t in tiempos:
        fhr = int(round((t - t_ini).total_seconds() / 3600))
        if fhr % a.cada:
            continue
        filas = []
        ext = {"stp": [], "sherbe": [], "nst": [], "vgp": [], "dT": []}
        n = {"stp": 0, "hslc": 0, "nst": 0, "puntos": 0}
        todo = {}                                              # índices de todas las celdas, para la malla de 0,25°
        for dom in sorted(por_t[t], reverse=True):            # d02 primero
            c = leer(por_t[t][dom])
            if dom not in mar_geo:                             # la malla no cambia: una vez por dominio
                mar_geo[dom] = zonas_geo.es_mar(c["lat"], c["lon"])
            ok = c["mar"] & mar_geo[dom]
            ok[:BORDE, :] = ok[-BORDE:, :] = ok[:, :BORDE] = ok[:, -BORDE:] = False
            if dom == 2:
                caja_d02 = [float(c["lat"].min()), float(c["lon"].min()), float(c["lat"].max()), float(c["lon"].max())]
            elif caja_d02:
                dentro = ((c["lat"] >= caja_d02[0]) & (c["lat"] <= caja_d02[2]) & (c["lon"] >= caja_d02[1]) & (c["lon"] <= caja_d02[3]))
                ok &= ~dentro
            if not ok.any():
                continue
            q = procesar(c, ok)
            la, lo = c["lat"][ok], c["lon"][ok]
            if per is not None:
                try:
                    per.agregar(fhr, t.strftime("%Y-%m-%dT%H:%MZ"), q, la, lo)
                except Exception as e:
                    print(f"  (perfiles +{fhr} h: {e})")
            paso = c["dx_km"] / 111.195
            f_stp, f_sh, f_ns = q["stp"] <= UMBRAL["stp"], q["hslc"], q["nst"] > UMBRAL["nst"]
            for i in np.where(f_stp | f_sh | f_ns)[0]:
                filas.append([r(la[i], 3), r(lo[i], 3), r(q["stp"][i], 2), r(q["sherbe"][i], 2), r(q["nst"][i], 2),
                              r(q["dT"][i], 1), r(q["dZ"][i], 1), r(q["w850"][i], 0), r(q["mlcape"][i], 0),
                              r(q["srh500"][i], 0), r(q["ebsmu"][i] * MS_A_KT, 0), r(q["mucape"][i], 0),
                              r(q["vgp"][i], 2), r(q["mllcl"][i], 0), int(bool(q["hslc"][i])), r(paso, 3), r(q["mlcin"][i], 0)])
            if exp is not None:
                for k in ("stp", "sherbe", "nst", "vgp", "hslc", "mlcape", "mucape", "mlcape3", "mlcin", "mllcl", "srh500",
                          "ebsmu", "shr01", "bwd06", "lr01", "t850", "w850", "dZ", "dT"):
                    todo.setdefault(k, []).append(np.asarray(q[k], float))
                todo.setdefault("_la", []).append(la); todo.setdefault("_lo", []).append(lo)
            for k, src in (("stp", q["stp"]), ("sherbe", q["sherbe"]), ("nst", q["nst"]), ("vgp", q["vgp"]), ("dT", q["dT"])):
                ext[k].append(src)
            n["stp"] += int(f_stp.sum()); n["hslc"] += int(f_sh.sum()); n["nst"] += int(f_ns.sum()); n["puntos"] += int(ok.sum())
        if not ext["stp"]:
            continue
        cat = {k: np.concatenate(v) for k, v in ext.items()}
        pasos.append({"fhr": fhr, "valida": t.strftime("%Y-%m-%dT%H:%MZ"),
                      "extremos": {"stp": r(np.nanmin(cat["stp"]), 2), "sherbe": r(np.nanmax(cat["sherbe"]), 2),
                                   "nst": r(np.nanmax(cat["nst"]), 2), "vgp": r(np.nanmax(cat["vgp"]), 2), "dT": r(np.nanmax(cat["dT"]), 1)},
                      "n": n, "celdas": filas})
        if exp is not None and todo:
            try:
                qq = {k: np.concatenate(v) for k, v in todo.items()}
                if malla is None:                              # puntos de 0,25° que el WRF cubre (fijos en la corrida)
                    mla, mlo, mz = ic.malla_costa()
                    _, cnt = ic.agregar_a_malla(qq, qq["_la"], qq["_lo"], mla, mlo)
                    m = cnt >= 2
                    malla = (mla[m], mlo[m], [z for z, k in zip(mz, m) if k])
                    exp.fijar_puntos(*malla)
                ag, _ = ic.agregar_a_malla(qq, qq["_la"], qq["_lo"], malla[0], malla[1])
                exp.agregar(fhr, t.strftime("%Y-%m-%dT%H:%MZ"), ag, malla[0], malla[1])
            except Exception as e:
                print(f"  (índices costeros +{fhr} h: {e})"); exp = None
        print(f"  +{fhr:02d} h: STP mín {np.nanmin(cat['stp']):.2f} · SHERBE máx {np.nanmax(cat['sherbe']):.2f} · "
              f"NST máx {np.nanmax(cat['nst']):.2f} · {len(filas)} celdas sobre umbral de {n['puntos']}")
    out = {"version": VERSION, "corrida": t_ini.strftime("%Y-%m-%dT%HZ"),
           "generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "fuente": "WRF 4.8.1 ARW propio (MeteoIA): d01 12 km y d02 3 km; NST con vorticidad a 36 km; inicial y bordes GFS 0,25°",
           "dominio_fino": [r(v, 2) for v in caja_d02] if caja_d02 else None,
           "umbrales": UMBRAL, "solo_oceano": True, "completo": True, "errores": [],
           "columnas": ["lat", "lon", "stp", "sherbe", "nst", "dT", "dZ_km", "w850_kt", "mlcape", "srh500", "ebsmu_kt",
                        "mucape", "vgp", "mllcl", "hslc", "paso", "mlcin"],
           "pasos": pasos}
    salida.parent.mkdir(parents=True, exist_ok=True)
    salida.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"WRF: {len(pasos)} plazos → {salida} ({os.path.getsize(salida) / 1e3:.0f} kB)")
    if per is not None:
        try:
            per.guardar()
        except Exception as e:
            print(f"  (no se guardaron los perfiles: {e})")
    if exp is not None and exp.plazos:
        try:
            exp.guardar()
        except Exception as e:
            print(f"  (no se guardaron los índices costeros: {e})")


if __name__ == "__main__":
    main()
