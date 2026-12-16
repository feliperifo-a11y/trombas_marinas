#!/usr/bin/env python3
"""Fuego y humo en la zona terrestre de las zonas III a VI (Valparaíso a San Pedro) → data/fuego.json

Trasladado desde MeteoIA (meteo_naval, página Desarrollo) y limitado al territorio de las zonas III a VI del Cuadro "F"
(data/geo/tierra_III_VI.json: límites regionales recortados entre 33°01,8′ S y 48° S, prolongando hacia el interior
los paralelos que separan las zonas en la costa). Cada foco y cada ciudad lleva su zona y su región.

Tres insumos, todos abiertos:
1. Focos de calor VIIRS 375 m de NASA FIRMS (S-NPP, NOAA-20 y NOAA-21), últimas 24 h. Se usan los archivos
   regionales públicos de Sudamérica; si existe la variable FIRMS_MAP_KEY (secreto de Actions), se usa la API de
   área, que no depende de esos archivos. Se descartan los focos de confianza baja y los que caen fuera del territorio de las zonas III a VI.
   Cada foco es el centro de un píxel de 375 m y puede ser fuego, humo caliente, quema agrícola o una fuente
   industrial: es una detección satelital, no un incendio confirmado por CONAF.
2. Meteorología de incendio en cada grupo de focos y en ciudades: Open-Meteo (modelos de pronóstico, mejor
   combinación disponible). Se informa el factor 30-30-30 (temperatura sobre 30 °C, humedad relativa bajo 30 % y
   viento sobre 30 km/h a la misma hora), criterio de divulgación usado por CONAF; no es un índice oficial de peligro.
3. Humo: material particulado fino MP2,5 y espesor óptico de aerosoles (AOD 550 nm) del pronóstico global de
   composición atmosférica CAMS (Copernicus), servido por Open-Meteo (≈ 0,4°). El promedio diario modelado se
   compara con los valores del DS N° 12/2011 del Ministerio del Medio Ambiente (norma diaria 50 µg/m³; niveles de
   Alerta 80–109, Preemergencia 110–169 y Emergencia 170 o más). Es referencial: los episodios los declara la
   autoridad con mediciones de estaciones.

Salida: data/fuego.json. Si se generó hace menos de 50 minutos no vuelve a consultar (FORZAR=1 lo obliga).
Nunca hace fallar el flujo de trabajo: ante un error conserva la última salida válida.
"""
import csv
import io
import json
import math
import os
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

RAIZ = Path(__file__).resolve().parent.parent
SALIDA = RAIZ / "data" / "fuego.json"
TIERRA = RAIZ / "data" / "geo" / "tierra_III_VI.json"
COMUNAS = RAIZ / "data" / "geo" / "comunas_III_VI.json"  # límites comunales (BCN) simplificados, para nombrar los focos
CAB = {"User-Agent": "trombasmarinas.cl/1.0 (fuego y humo, zonas III a VI)"}
VERSION = 2  # 2: comuna de cada foco y grupo
ZONA = "America/Santiago"

# Caja de las zonas III a VI en tierra (se filtra luego con data/geo/tierra_III_VI.json).
OESTE, SUR, ESTE, NORTE = -76.0, -48.1, -66.0, -32.9
# Límites de las zonas en la costa (data/geo/metarea.json): (zona, latitud norte, latitud sur).
ZONAS = [("III", -33.03, -35.33), ("IV", -35.33, -38.37), ("V", -38.37, -41.8), ("VI", -41.8, -48.0)]


def zona_de(lat):
    for z, norte, sur in ZONAS:
        if sur <= lat <= norte:
            return z
    return None

FIRMS_PUBLICO = [
    ("S-NPP", "https://firms.modaps.eosdis.nasa.gov/data/active_fire/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_South_America_24h.csv"),
    ("NOAA-20", "https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_South_America_24h.csv"),
    ("NOAA-21", "https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_South_America_24h.csv"),
]
FIRMS_API = [("S-NPP", "VIIRS_SNPP_NRT"), ("NOAA-20", "VIIRS_NOAA20_NRT"), ("NOAA-21", "VIIRS_NOAA21_NRT")]

# Ciudades de referencia para humo y condiciones de incendio dentro de las zonas III a VI
# (Viña del Mar queda al norte de 33°01,8′ S, en la zona II, y no se incluye).
CIUDADES = [
    ("Valparaíso", -33.047, -71.612), ("Quilpué", -33.047, -71.442), ("Santiago", -33.449, -70.669),
    ("San Antonio", -33.593, -71.621), ("Rancagua", -34.170, -70.744), ("San Fernando", -34.585, -70.989),
    ("Curicó", -34.983, -71.239), ("Talca", -35.427, -71.655), ("Linares", -35.846, -71.593),
    ("Chillán", -36.607, -72.103), ("Concepción", -36.827, -73.050), ("Los Ángeles", -37.469, -72.354),
    ("Temuco", -38.736, -72.590), ("Valdivia", -39.814, -73.246), ("Osorno", -40.574, -73.133),
    ("Puerto Montt", -41.469, -72.942), ("Castro", -42.480, -73.762), ("Chaitén", -42.916, -72.709),
    ("Puerto Aysén", -45.403, -72.692), ("Coyhaique", -45.571, -72.068),
]

# DS N° 12/2011 MMA, MP2,5 (promedio de 24 h, µg/m³).
NIVELES_MP25 = [
    (170, "emergencia", "Emergencia (≥ 170)"),
    (110, "preemergencia", "Preemergencia (110–169)"),
    (80, "alerta", "Alerta (80–109)"),
    (50, "sobre_norma", "Sobre la norma diaria (50–79)"),
    (0, "bajo_norma", "Bajo la norma diaria (< 50)"),
]
DIST_GRUPO_KM = 1.5     # detecciones a menos de esta distancia forman un mismo grupo
MAX_GRUPOS_METEO = 80   # grupos con meteorología (los de más detecciones)


def ahora():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%MZ")


def km(lat1, lon1, lat2, lon2):
    r = math.radians
    a = math.sin(r(lat2 - lat1) / 2) ** 2 + math.cos(r(lat1)) * math.cos(r(lat2)) * math.sin(r(lon2 - lon1) / 2) ** 2
    return 12742.0 * math.asin(math.sqrt(a))


# ---------------------------------------------------------------- focos FIRMS
def leer_csv(texto, satelite, estado):
    filas = []
    lector = csv.DictReader(io.StringIO(texto))
    if not lector.fieldnames or "latitude" not in lector.fieldnames:
        raise ValueError("respuesta sin columnas FIRMS")
    for f in lector:
        try:
            lat, lon = float(f["latitude"]), float(f["longitude"])
        except (KeyError, ValueError):
            continue
        if not (SUR <= lat <= NORTE and OESTE <= lon <= ESTE):
            continue
        conf = (f.get("confidence") or "").strip().lower()[:1]
        if conf == "l":
            estado["descartados_conf_baja"] += 1
            continue
        hhmm = (f.get("acq_time") or "0").zfill(4)
        try:
            t = datetime.strptime(f["acq_date"] + hhmm, "%Y-%m-%d%H%M").replace(tzinfo=timezone.utc)
        except (KeyError, ValueError):
            continue
        try:
            frp = float(f.get("frp") or 0)
        except ValueError:
            frp = 0.0
        filas.append({"lat": round(lat, 4), "lon": round(lon, 4), "t": iso(t), "frp": round(frp, 1),
                      "conf": "alta" if conf == "h" else "nominal", "sat": satelite,
                      "dn": "noche" if (f.get("daynight") or "").upper() == "N" else "día"})
    return filas


def bajar_focos():
    estado = {"fuente": "", "satelites": {}, "descartados_conf_baja": 0}
    clave = os.environ.get("FIRMS_MAP_KEY", "").strip()
    focos = []
    if clave:
        estado["fuente"] = "API de área FIRMS"
        for sat, prod in FIRMS_API:
            url = f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{clave}/{prod}/{OESTE},{SUR},{ESTE},{NORTE}/1"
            try:
                r = requests.get(url, headers=CAB, timeout=60)
                r.raise_for_status()
                nuevos = leer_csv(r.text, sat, estado)
                focos += nuevos
                estado["satelites"][sat] = "ok"
            except Exception as e:  # noqa: BLE001
                estado["satelites"][sat] = f"sin datos ({type(e).__name__})"
    if not clave or not any(v == "ok" for v in estado["satelites"].values()):
        estado["fuente"] = "archivos públicos FIRMS Sudamérica 24 h"
        for sat, url in FIRMS_PUBLICO:
            try:
                r = requests.get(url, headers=CAB, timeout=90)
                r.raise_for_status()
                focos += leer_csv(r.text, sat, estado)
                estado["satelites"][sat] = "ok"
            except Exception as e:  # noqa: BLE001
                estado["satelites"][sat] = f"sin datos ({type(e).__name__})"
    return focos, estado


def asignar_region(focos):
    """Deja los focos en tierra de las zonas III a VI y les asigna región y zona."""
    geo = json.loads(TIERRA.read_text(encoding="utf-8"))
    polis = [shape(f["geometry"]) for f in geo["features"]]
    nombres = [f["properties"]["region"] for f in geo["features"]]
    arbol = STRtree(polis)
    dentro = []
    for f in focos:
        p = Point(f["lon"], f["lat"])
        idx = [i for i in arbol.query(p) if polis[i].contains(p)]
        if not idx:
            # Tolerancia de borde costero (límite simplificado a 0,01°): hasta ~2 km de la región más cercana,
            # siempre que el foco quede entre los paralelos de las zonas III a VI.
            i = int(arbol.nearest(p))
            if polis[i].distance(p) > 0.02 or zona_de(f["lat"]) is None:
                continue
            idx = [i]
        f["region"] = nombres[idx[0]]
        f["zona"] = zona_de(f["lat"])
        dentro.append(f)
    asignar_comuna(dentro)
    return dentro


def asignar_comuna(focos):
    """Nombre de la comuna de cada foco; en la costa o un borde simplificado, la comuna más cercana a menos de ~5 km."""
    try:
        geo = json.loads(COMUNAS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    polis = [shape(f["geometry"]) for f in geo["features"]]
    nombres = [f["properties"]["comuna"] for f in geo["features"]]
    arbol = STRtree(polis)
    for f in focos:
        p = Point(f["lon"], f["lat"])
        idx = [i for i in arbol.query(p) if polis[i].contains(p)]
        if not idx:
            i = int(arbol.nearest(p))
            idx = [i] if polis[i].distance(p) <= 0.05 else []
        f["comuna"] = nombres[idx[0]] if idx else None


def agrupar(focos):
    """Grupos por enlace simple: detecciones a menos de DIST_GRUPO_KM quedan en el mismo grupo."""
    n = len(focos)
    padre = list(range(n))

    def raiz(i):
        while padre[i] != i:
            padre[i] = padre[padre[i]]
            i = padre[i]
        return i

    celda = 0.02  # ≈ 2 km
    cubetas = defaultdict(list)
    for i, f in enumerate(focos):
        cubetas[(int(f["lat"] // celda), int(f["lon"] // celda))].append(i)
    for (cy, cx), idx in cubetas.items():
        vecinos = [j for dy in (-1, 0, 1) for dx in (-1, 0, 1) for j in cubetas.get((cy + dy, cx + dx), [])]
        for i in idx:
            for j in vecinos:
                if j > i and km(focos[i]["lat"], focos[i]["lon"], focos[j]["lat"], focos[j]["lon"]) <= DIST_GRUPO_KM:
                    padre[raiz(i)] = raiz(j)
    miembros = defaultdict(list)
    for i in range(n):
        miembros[raiz(i)].append(focos[i])
    grupos = []
    for lista in miembros.values():
        lat = sum(f["lat"] for f in lista) / len(lista)
        lon = sum(f["lon"] for f in lista) / len(lista)
        tiempos = sorted(f["t"] for f in lista)
        grupos.append({
            "lat": round(lat, 4), "lon": round(lon, 4), "n": len(lista),
            "frp_max": max(f["frp"] for f in lista), "frp_total": round(sum(f["frp"] for f in lista), 1),
            "primera": tiempos[0], "ultima": tiempos[-1],
            "region": Counter(f["region"] for f in lista).most_common(1)[0][0],
            "zona": Counter(f["zona"] for f in lista).most_common(1)[0][0],
            "comuna": (Counter(f.get("comuna") for f in lista if f.get("comuna")).most_common(1) or [[None]])[0][0],
            "comunas": [c for c, _ in Counter(f.get("comuna") for f in lista if f.get("comuna")).most_common()],
            "satelites": sorted({f["sat"] for f in lista}),
            "alta": sum(1 for f in lista if f["conf"] == "alta"),
            "extension_km": round(max((km(lat, lon, f["lat"], f["lon"]) for f in lista), default=0) * 2, 1),
        })
    grupos.sort(key=lambda g: (-g["n"], -g["frp_total"]))
    return grupos


# ---------------------------------------------------------------- Open-Meteo
def open_meteo(url, puntos, params):
    """Consulta varios puntos en una llamada; devuelve una lista en el mismo orden."""
    salida = []
    for k in range(0, len(puntos), 50):
        tramo = puntos[k:k + 50]
        p = dict(params)
        p["latitude"] = ",".join(f"{la:.4f}" for la, _ in tramo)
        p["longitude"] = ",".join(f"{lo:.4f}" for _, lo in tramo)
        r = requests.get(url, params=p, headers=CAB, timeout=60)
        r.raise_for_status()
        j = r.json()
        salida += j if isinstance(j, list) else [j]
    if len(salida) != len(puntos):
        raise ValueError("Open-Meteo devolvió una cantidad distinta de puntos")
    return salida


HORARIO_MET = "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m"


def es_303030(t, hr, v):
    return t is not None and hr is not None and v is not None and t > 30 and hr < 30 and v > 30


def resumen_meteo(h, desde, horas):
    """Resumen de las próximas `horas` horas desde `desde` (ISO local 'AAAA-MM-DDTHH:MM')."""
    tiempos = h["time"]
    i0 = next((i for i, t in enumerate(tiempos) if t >= desde), 0)
    rango = range(i0, min(i0 + horas, len(tiempos)))
    def val(c, i):
        v = h[c][i]
        return None if v is None else round(v, 1)
    act = {
        "t": val("temperature_2m", i0), "hr": val("relative_humidity_2m", i0),
        "v": val("wind_speed_10m", i0), "r": val("wind_gusts_10m", i0), "dir": val("wind_direction_10m", i0),
    }
    ts = [val("temperature_2m", i) for i in rango if val("temperature_2m", i) is not None]
    hrs = [val("relative_humidity_2m", i) for i in rango if val("relative_humidity_2m", i) is not None]
    vs = [val("wind_speed_10m", i) for i in rango if val("wind_speed_10m", i) is not None]
    rs = [val("wind_gusts_10m", i) for i in rango if val("wind_gusts_10m", i) is not None]
    h30 = [tiempos[i][11:16] for i in rango if es_303030(val("temperature_2m", i), val("relative_humidity_2m", i), val("wind_speed_10m", i))]
    return {
        "actual": act,
        "t_max": max(ts) if ts else None, "hr_min": min(hrs) if hrs else None,
        "v_max": max(vs) if vs else None, "r_max": max(rs) if rs else None,
        "horas_303030": len(h30), "primera_303030": h30[0] if h30 else None,
    }


def meteo_grupos(grupos, hora_local):
    sel = grupos[:MAX_GRUPOS_METEO]
    if not sel:
        return "sin grupos"
    datos = open_meteo("https://api.open-meteo.com/v1/forecast", [(g["lat"], g["lon"]) for g in sel],
                       {"hourly": HORARIO_MET, "forecast_days": 2, "timezone": ZONA, "wind_speed_unit": "kmh"})
    for g, d in zip(sel, datos):
        g["meteo"] = resumen_meteo(d["hourly"], hora_local, 24)
    return "ok"


def nivel_mp25(v):
    if v is None:
        return None
    for umbral, clave, _ in NIVELES_MP25:
        if v >= umbral:
            return clave
    return "bajo_norma"


def ciudades(hora_local):
    puntos = [(la, lo) for _, la, lo in CIUDADES]
    met = open_meteo("https://api.open-meteo.com/v1/forecast", puntos,
                     {"hourly": HORARIO_MET, "daily": "temperature_2m_max,temperature_2m_min",
                      "forecast_days": 4, "timezone": ZONA, "wind_speed_unit": "kmh"})
    aire = open_meteo("https://air-quality-api.open-meteo.com/v1/air-quality", puntos,
                      {"hourly": "pm2_5,pm10,aerosol_optical_depth", "forecast_days": 4, "timezone": ZONA,
                       "domains": "cams_global"})
    salida = []
    for (nombre, la, lo), m, a in zip(CIUDADES, met, aire):
        dias = []
        for k, dia in enumerate(m["daily"]["time"]):
            hm, ha = m["hourly"], a["hourly"]
            im = [i for i, t in enumerate(hm["time"]) if t.startswith(dia)]
            ia = [i for i, t in enumerate(ha["time"]) if t.startswith(dia)]
            pm = [ha["pm2_5"][i] for i in ia if ha["pm2_5"][i] is not None]
            aod = [ha["aerosol_optical_depth"][i] for i in ia if ha["aerosol_optical_depth"][i] is not None]
            hrs = [hm["relative_humidity_2m"][i] for i in im if hm["relative_humidity_2m"][i] is not None]
            vs = [hm["wind_speed_10m"][i] for i in im if hm["wind_speed_10m"][i] is not None]
            h30 = sum(1 for i in im if es_303030(hm["temperature_2m"][i], hm["relative_humidity_2m"][i], hm["wind_speed_10m"][i]))
            prom = round(sum(pm) / len(pm), 1) if len(pm) >= 18 else None  # promedio diario solo con ≥ 18 h modeladas
            dias.append({
                "fecha": dia, "t_max": m["daily"]["temperature_2m_max"][k], "t_min": m["daily"]["temperature_2m_min"][k],
                "hr_min": round(min(hrs)) if hrs else None, "v_max": round(max(vs)) if vs else None, "horas_303030": h30,
                "mp25_prom": prom, "mp25_max_h": round(max(pm), 1) if pm else None, "nivel": nivel_mp25(prom),
                "aod_max": round(max(aod), 2) if aod else None,
            })
        salida.append({"nombre": nombre, "lat": la, "lon": lo, "zona": zona_de(la),
                       "actual": resumen_meteo(m["hourly"], hora_local, 1)["actual"], "dias": dias})
    return salida


# ---------------------------------------------------------------- principal
def main():
    t0 = ahora()
    if SALIDA.exists() and os.environ.get("FORZAR") != "1":
        try:
            prev = json.loads(SALIDA.read_text(encoding="utf-8"))
            gen = datetime.strptime(prev["generado"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=timezone.utc)
            if prev.get("version") == VERSION and t0 - gen < timedelta(minutes=50):
                print("fuego: salida reciente, no se vuelve a consultar")
                return
        except Exception:  # noqa: BLE001
            pass
    hora_local = t0.astimezone(ZoneInfo(ZONA)).strftime("%Y-%m-%dT%H:00")

    estado = {}
    focos, estado["firms"] = bajar_focos()
    focos = asignar_region(focos)
    grupos = agrupar(focos)
    try:
        estado["meteo_grupos"] = meteo_grupos(grupos, hora_local)
    except Exception as e:  # noqa: BLE001
        estado["meteo_grupos"] = f"sin datos ({type(e).__name__})"
    try:
        lista_ciudades = ciudades(hora_local)
        estado["ciudades"] = "ok"
    except Exception as e:  # noqa: BLE001
        lista_ciudades = []
        estado["ciudades"] = f"sin datos ({type(e).__name__})"

    if not any(v == "ok" for v in estado["firms"]["satelites"].values()) and not lista_ciudades:
        print("fuego: sin focos ni ciudades; se conserva la salida anterior", estado)
        return

    por_region = Counter(f["region"] for f in focos)
    por_zona = Counter(f["zona"] for f in focos)
    por_comuna = Counter(f.get("comuna") for f in focos if f.get("comuna"))
    salida = {
        "version": VERSION,
        "generado": iso(t0),
        "hora_local_ref": hora_local,
        "estado": estado,
        "focos": focos,
        "grupos": grupos,
        "por_region": por_region.most_common(),
        "por_comuna": por_comuna.most_common(),
        "por_zona": [[z, por_zona.get(z, 0)] for z, _, _ in ZONAS],
        "zonas": [{"id": z, "norte": n, "sur": s} for z, n, s in ZONAS],
        "ciudades": lista_ciudades,
        "niveles_mp25": [{"desde": u, "clave": c, "nombre": n} for u, c, n in reversed(NIVELES_MP25)],
        "criterios": {
            "agrupacion_km": DIST_GRUPO_KM,
            "303030": "temperatura > 30 °C, humedad relativa < 30 % y viento medio > 30 km/h en la misma hora",
            "mp25": "promedio diario modelado (≥ 18 h) comparado con DS N° 12/2011 MMA",
        },
        "atribucion": [
            "Focos: NASA FIRMS, VIIRS 375 m (LANCE)",
            "Meteorología: Open-Meteo (CC BY 4.0)",
            "MP2,5 y AOD: Copernicus Atmosphere Monitoring Service (CAMS), vía Open-Meteo",
            "Límites regionales: Natural Earth (dominio público), recortados a las zonas III a VI del Cuadro \"F\"",
        ],
    }
    SALIDA.write_text(json.dumps(salida, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"fuego: {len(focos)} focos en {len(grupos)} grupos; ciudades {len(lista_ciudades)}; {estado}")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        print("fuego: error, se conserva la salida anterior:", repr(e), file=sys.stderr)
    sys.exit(0)
