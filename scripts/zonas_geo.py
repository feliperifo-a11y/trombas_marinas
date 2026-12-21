"""Pertenencia de puntos a las zonas marítimas de data/geo/metarea.json (Cuadro "F" y áreas oceánicas).

Los polígonos de las zonas cubren solo mar: excluyen el continente, los lagos interiores y el agua continental
de Argentina. Se usan para dos fines:
  · descartar celdas de agua que no son mar (por ejemplo, lagunas que el modelo marca como agua), y
  · asignar cada celda a su zona por posición, no solo por latitud.
Solo requiere numpy (prueba par-impar vectorizada sobre todos los anillos).
"""
import json
from pathlib import Path

import numpy as np

METAREA = Path(__file__).resolve().parent.parent / "data" / "geo" / "metarea.json"
_CACHE = {}


def _anillos(geom):
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    for p in polys:
        for anillo in p:
            a = np.asarray(anillo, float)
            if len(a) >= 4:
                yield a


def zonas(ids=None):
    """Lista de (id, anillos, caja) de metarea.json; ids filtra por identificador de zona."""
    if "todas" not in _CACHE:
        fc = json.loads(METAREA.read_text(encoding="utf-8"))
        out = []
        for f in fc["features"]:
            an = list(_anillos(f["geometry"]))
            todo = np.vstack(an)
            out.append((f["properties"]["id"], an, (todo[:, 0].min(), todo[:, 0].max(), todo[:, 1].min(), todo[:, 1].max())))
        _CACHE["todas"] = out
    return [z for z in _CACHE["todas"] if ids is None or z[0] in ids]


def dentro(lat, lon, anillos, caja=None):
    """Máscara booleana: puntos (lat, lon) dentro de los anillos (regla par-impar)."""
    lat = np.asarray(lat, float); lon = np.asarray(lon, float)
    res = np.zeros(lat.shape, bool)
    sel = np.ones(lat.shape, bool)
    if caja is not None:
        sel = (lon >= caja[0]) & (lon <= caja[1]) & (lat >= caja[2]) & (lat <= caja[3])
    if not sel.any():
        return res
    x, y = lon[sel], lat[sel]
    ins = np.zeros(x.shape, bool)
    for a in anillos:
        x1, y1, x2, y2 = a[:-1, 0], a[:-1, 1], a[1:, 0], a[1:, 1]
        for i in range(len(x1)):
            c = (y1[i] > y) != (y2[i] > y)
            if c.any():
                xc = x1[i] + (y[c] - y1[i]) * (x2[i] - x1[i]) / (y2[i] - y1[i])
                ins[np.where(c)[0][x[c] < xc]] ^= True
    res[sel] = ins
    return res


def es_mar(lat, lon):
    """True donde el punto cae en alguna zona marítima de metarea.json."""
    m = np.zeros(np.shape(lat), bool)
    for _, an, caja in zonas():
        m |= dentro(lat, lon, an, caja)
    return m


def zona_de(lat, lon, ids):
    """Identificador de zona (o None) para cada punto, entre las zonas ids."""
    lat = np.atleast_1d(np.asarray(lat, float)); lon = np.atleast_1d(np.asarray(lon, float))
    out = np.full(lat.shape, None, dtype=object)
    for zid, an, caja in zonas(ids):
        m = dentro(lat, lon, an, caja) & (out == None)  # noqa: E711
        out[m] = zid
    return out
