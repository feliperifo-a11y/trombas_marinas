"""Series por punto piloto: los índices de trombas de GFS, IFS, MONAN y WRF en los mismos lugares y a la misma hora válida.

Lee los índices costeros completos (data/indices_costa_gfs.json, data/indices_costa_ecmwf.json, escritos por
indices_costa.py), los índices completos de MONAN (data/monan_indices.json con las celdas de data/monan_campos.json)
y los del WRF propio, que publica MeteoIA (https://meteoia.cl/data/indices_costa_wrf.json). En cada punto piloto toma
el punto de mar más cercano de cada modelo, dentro de MAX_KM, y escribe data/series_puntos.json.

GFS e IFS son celdas de 0,25°. El WRF también está en esa malla, pero cada punto resume las celdas de 3 km que caen en
él: STP y CIN con el mínimo, NST, SHERBE y VGP con el máximo, el resto con la media. Por eso su NST tiende a salir más
alto que el de un modelo de 25 km. MONAN es la celda de su malla variable (3 a 12 km en la costa) más cercana.
"""
import json
import math
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
DATA = RAIZ / "data"
URL_WRF = "https://meteoia.cl/data/indices_costa_wrf.json"
URL_PERF_WRF = "https://meteoia.cl/data/perfiles_wrf.json"
MAX_KM = 40.0

# Lugares con trombas registradas en el catálogo (data/trombas_eventos.json); coordenadas del evento o del grupo de eventos
SITIOS = [
    ("coliumo", "Coliumo y Pingueral (Tomé)", -36.53, -72.94),
    ("concepcion", "Bahía de Concepción y Tumbes", -36.62, -73.08),
    ("arauco", "Golfo de Arauco, frente a Coronel", -37.02, -73.18),
    ("lebu", "Lebu y Morguilla", -37.64, -73.68),
    ("tirua", "Tirúa", -38.345, -73.51),
    ("maule", "Curanipe y Cobquecura", -36.00, -72.75),
    ("chiloe", "Mar interior de Chiloé, Queilén", -42.89, -73.45),
    ("taitao", "Península de Taitao", -46.16, -75.75),
]

# Variable: nombre, unidad, umbral (o None), lado del umbral ("<=" o ">"), nombres de columna en cada fuente
VARIABLES = [
    ("nst", "NST", "", 1.0, ">", ("nst",)),
    ("stp", "STP (HS)", "", -0.1, "<=", ("stp",)),
    ("sherbe", "SHERBE", "", 1.0, ">", ("sherbe",)),
    ("mlcape", "MLCAPE", "J/kg", None, None, ("mlcape",)),
    ("mlcin", "CIN (capa mezclada)", "J/kg", None, None, ("mlcin",)),
    ("dT", "ΔT mar − 850 hPa (mar del modelo)", "°C", None, None, ("dT",)),
    ("dT_oisst", "ΔT mar − 850 hPa (mar OISST)", "°C", None, None, ("dT_oisst",)),
    ("srh500", "SRH 0–500 m", "m²/s²", None, None, ("srh500",)),
    ("ebsmu_kt", "Cizalle efectivo", "kt", None, None, ("ebsmu_kt",)),
    ("mllcl", "Base de nube (LCL)", "m", None, None, ("mllcl",)),
    ("w850_kt", "Viento 850 hPa", "kt", None, None, ("w850_kt",)),
]


def km(la1, lo1, la2, lo2):
    p = math.pi / 180
    a = math.sin((la2 - la1) * p / 2) ** 2 + math.cos(la1 * p) * math.cos(la2 * p) * math.sin((lo2 - lo1) * p / 2) ** 2
    return 12742 * math.asin(math.sqrt(a))


def leer(fuente):
    try:
        if str(fuente).startswith("https://"):
            req = urllib.request.Request(f"{fuente}?t={int(datetime.now().timestamp())}", headers={"Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0 (compatible; trombasmarinas.cl series_puntos)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        p = Path(fuente)
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
    except Exception as e:
        print(f"  sin {fuente}: {e}")
        return None


def puntos_costa(d):
    """lat, lon de cada punto y una función que da la serie de una columna en el punto k."""
    col = {c: i for i, c in enumerate(d["columnas"])}
    def serie(nombre, k):
        if nombre not in col:
            return None
        i, e = col[nombre], d["escala"][col[nombre]]
        return [None if p["datos"][i][k] is None else round(p["datos"][i][k] / e, 2) for p in d["plazos"]]
    return d["lat"], d["lon"], serie, [p["valida"] for p in d["plazos"]]


def puntos_monan(ind, cam):
    col = {c: i for i, c in enumerate(ind["columnas"])}
    lat, lon = [], []
    for c in ind["celdas"]:
        vs = cam["celdas"][c]
        lat.append(sum(cam["vlat"][v] for v in vs) / len(vs)); lon.append(sum(cam["vlon"][v] for v in vs) / len(vs))
    def serie(nombre, k):
        if nombre not in col:
            return None
        i, e = col[nombre], ind["escala"][col[nombre]]
        return [None if p["datos"][i][k] is None else round(p["datos"][i][k] / e, 2) for p in ind["plazos"]]
    borde = [bool(cam["borde"][c]) for c in ind["celdas"]]
    return lat, lon, serie, [p["valida"] for p in ind["plazos"]], borde


def main():
    fuentes = {}
    for m, ruta in (("gfs", DATA / "indices_costa_gfs.json"), ("ecmwf", DATA / "indices_costa_ecmwf.json")):
        d = leer(ruta)
        if d:
            fuentes[m] = (d, *puntos_costa(d), None)
    w = leer(sys.argv[1] if len(sys.argv) > 1 else URL_WRF)
    if w:
        fuentes["wrf"] = (w, *puntos_costa(w), None)
    ind, cam = leer(DATA / "monan_indices.json"), leer(DATA / "monan_campos.json")
    # Perfiles para el Skew-T: los de MONAN vienen dentro de monan_indices.json; los del WRF, de MeteoIA
    if ind and ind.get("perfiles"):
        (DATA / "perfiles_monan.json").write_text(json.dumps(ind["perfiles"], ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    pw = leer(sys.argv[2] if len(sys.argv) > 2 else URL_PERF_WRF)
    if pw:
        (DATA / "perfiles_wrf.json").write_text(json.dumps(pw, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    perfiles = [m for m in ("gfs", "ecmwf", "monan", "wrf") if (DATA / f"perfiles_{m}.json").exists()]
    print("  perfiles disponibles: " + (", ".join(perfiles) or "ninguno"))
    if ind and cam and ind.get("corrida") == cam.get("corrida"):
        fuentes["monan"] = (ind, *puntos_monan(ind, cam))
    if not fuentes:
        raise SystemExit("Sin índices de ningún modelo")

    modelos = {}
    for m, (d, *_rest) in fuentes.items():
        modelos[m] = {"corrida": d.get("corrida"), "fuente": d.get("fuente"), "tsm_oisst": d.get("tsm_oisst")}
    sitios = []
    for sid, nombre, la0, lo0 in SITIOS:
        s = {"id": sid, "nombre": nombre, "lat": la0, "lon": lo0, "modelos": {}}
        for m, (d, lat, lon, serie, validas, borde) in fuentes.items():
            mejor, dmin = None, MAX_KM
            for k in range(len(lat)):
                if borde and borde[k]:
                    continue
                dk = km(la0, lo0, lat[k], lon[k])
                if dk < dmin:
                    mejor, dmin = k, dk
            if mejor is None:
                continue
            series = {}
            for v in VARIABLES:
                x = serie(v[5][0], mejor)
                if x is not None and any(y is not None for y in x):
                    series[v[0]] = x
            s["modelos"][m] = {"lat": round(lat[mejor], 3), "lon": round(lon[mejor], 3), "dist_km": round(dmin, 1),
                               "valida": validas, "series": series}
        sitios.append(s)
        print(f"  {nombre}: " + ", ".join(f"{m} a {v['dist_km']} km" for m, v in s["modelos"].items()))
    out = {"version": 1, "perfiles": perfiles, "generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "max_km": MAX_KM,
           "modelos": modelos,
           "variables": [{"k": v[0], "nombre": v[1], "unidad": v[2], "umbral": v[3], "lado": v[4]} for v in VARIABLES],
           "sitios": sitios,
           "nota": "Punto de mar más cercano de cada modelo dentro de max_km. GFS, IFS y WRF en la malla de 0,25°; el WRF "
                   "resume en cada punto sus celdas de 3 km (STP y CIN mínimo; NST, SHERBE y VGP máximo; el resto media). "
                   "MONAN: celda más cercana de su malla de 3 a 12 km, fuera de la zona de borde."}
    (DATA / "series_puntos.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Series por punto: {len(sitios)} sitios, modelos {', '.join(fuentes)} → data/series_puntos.json "
          f"({(DATA / 'series_puntos.json').stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
