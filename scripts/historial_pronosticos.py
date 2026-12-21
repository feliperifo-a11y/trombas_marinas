#!/usr/bin/env python3
"""Archivo mensual de lo que mostraban los pronósticos de trombas y los topes del satélite.

El sitio publica solo la corrida vigente; sin este archivo no se puede verificar después una tromba fuera de aviso
(por ejemplo, la observada por el CCAL el 16 de diciembre de 2026 en la zona VI). Por cada corrida nueva guarda un
resumen compacto:
  · ensambles (GEFS y ECMWF ENS): porcentaje de miembros por zona, criterio y hora válida, y el resumen por día;
  · determinísticos (GFS, ECMWF IFS, MONAN y WRF propio): celdas sobre umbral por zona y paso (STP, alto cizalle y CAPE bajo,
    NST). La zona se asigna con los polígonos marítimos de metarea.json, no solo por latitud.
  · topes convectivos observados (GOES-19 canal 13, calculados por MeteoIA): fracción de cada zona por barrido.
Salida: data/historial_pronosticos/AAAA-MM.json (se agrega; no se reescribe lo ya guardado).
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zonas_geo  # noqa: E402

RAIZ = Path(__file__).resolve().parent.parent
DATA = RAIZ / "data"
CARPETA = DATA / "historial_pronosticos"
ZONAS = [("III", -33.03, -35.33), ("IV", -35.33, -38.37), ("V", -38.37, -41.8), ("VI", -41.8, -48.0)]
TOPES_URL = "https://meteoia.cl/data/topes_trombas.json"


def leer(nombre):
    try:
        return json.loads((DATA / nombre).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def zonas_de(lat, lon):
    """Zona III a VI de cada celda según los polígonos marítimos de metarea.json (no solo por latitud):
    una celda en tierra o en agua continental queda sin zona."""
    return zonas_geo.zona_de(lat, lon, [z for z, _, _ in ZONAS])


def ensamble(d):
    if not d or not d.get("prob"):
        return None
    r = lambda v: [None if x is None else round(x) for x in v]  # noqa: E731
    return {"corrida": d.get("corrida"), "generado": d.get("generado"), "miembros": d.get("miembros"), "validas": d.get("validas"),
            "prob": {z: {k: r(v) for k, v in c.items()} for z, c in d["prob"].items()}, "prob_dia": d.get("prob_dia")}


def determinista(d):
    if not d or not d.get("pasos"):
        return None
    col = d["columnas"]
    i_lat, i_lon, i_stp, i_nst, i_hslc = (col.index(k) for k in ("lat", "lon", "stp", "nst", "hslc"))
    todas = {(c[i_lat], c[i_lon]) for p in d["pasos"] for c in p.get("celdas", [])}
    zona = {}
    if todas:
        pts = list(todas)
        zona = dict(zip(pts, zonas_de([q[0] for q in pts], [q[1] for q in pts])))
    pasos = []
    for p in d["pasos"]:
        n = {z: [0, 0, 0] for z, _, _ in ZONAS}
        for c in p.get("celdas", []):
            z = zona.get((c[i_lat], c[i_lon]))
            if not z:
                continue
            n[z][0] += c[i_stp] <= d["umbrales"]["stp"]
            n[z][1] += bool(c[i_hslc])
            n[z][2] += c[i_nst] > d["umbrales"]["nst"]
        pasos.append({"valida": p["valida"], "n": n})
    return {"corrida": d.get("corrida"), "generado": d.get("generado"), "orden": ["stp", "hslc", "nst"], "pasos": pasos}


def main():
    CARPETA.mkdir(parents=True, exist_ok=True)
    ahora = datetime.now(timezone.utc)
    ruta = CARPETA / f"{ahora:%Y-%m}.json"
    arch = json.loads(ruta.read_text(encoding="utf-8")) if ruta.exists() else {"version": 1, "corridas": {}, "topes": {}}
    nuevos = 0
    for clave, fn, nombre in (("gefs", ensamble, "trombas_prob.json"), ("ens_ecmwf", ensamble, "trombas_prob_ecmwf.json"),
                              ("gfs", determinista, "trombas.json"), ("ifs", determinista, "trombas_ecmwf.json"),
                              ("monan", determinista, "trombas_monan.json")):
        r = fn(leer(nombre))
        if not r or not r.get("corrida"):
            continue
        k = f"{clave}|{r['corrida']}"
        if k not in arch["corridas"]:
            arch["corridas"][k] = r; nuevos += 1
    try:   # WRF propio (se publica en meteoia.cl desde el Mac mini M6)
        r = determinista(requests.get("https://meteoia.cl/data/trombas_wrf.json", params={"t": int(ahora.timestamp())}, timeout=30).json())
        if r and r.get("corrida") and f"wrf|{r['corrida']}" not in arch["corridas"]:
            arch["corridas"][f"wrf|{r['corrida']}"] = r; nuevos += 1
    except Exception as e:  # noqa: BLE001
        print("historial: sin WRF propio:", repr(e)[:120])
    try:
        t = requests.get(TOPES_URL, params={"t": int(ahora.timestamp())}, timeout=30).json()
        for e in t.get("historial", []):
            h = e.pop("hora", None)
            if h and h not in arch["topes"]:
                arch["topes"][h] = e; nuevos += 1
    except Exception as e:  # noqa: BLE001
        print("historial: sin topes del satélite:", repr(e)[:120])
    if nuevos:
        arch["actualizado"] = ahora.strftime("%Y-%m-%dT%H:%MZ")
        ruta.write_text(json.dumps(arch, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"historial {ruta.name}: {nuevos} registros nuevos · {len(arch['corridas'])} corridas · {len(arch['topes'])} barridos")


if __name__ == "__main__":
    main()
