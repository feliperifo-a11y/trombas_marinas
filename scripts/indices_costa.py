"""Índices de trombas completos en la costa (zonas III a VI), sin el filtro de umbrales.

Los procesos de GFS e IFS calculan los índices en todas las celdas de mar, pero trombas.json y trombas_ecmwf.json solo
guardan las celdas que superan algún umbral. Este módulo guarda, además, todas las celdas de mar de las zonas III a VI
en cada plazo, con el mismo formato compacto de monan_indices.json (enteros escalados), para:
  · series por punto y comparación entre modelos aunque ningún índice supere el umbral;
  · verificación y calibración con días y lugares sin señal.

Agrega ΔT con la temperatura del mar de NOAA OISST v2.1 (último día disponible), porque la temperatura del mar de los
modelos frente a la costa puede venir varios grados más fría (caso de Coliumo, 25-12-2026).

Salidas:
  data/indices_costa_<modelo>.json            la corrida vigente (la publica la página)
  archivo_indices/indices_costa_<modelo>_<corrida>.json.gz   copia para el archivo histórico (release mensual)
"""
import gzip
import io
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import urllib.request

import zonas_geo

RAIZ = Path(__file__).resolve().parent.parent
ZONAS = ["III", "IV", "V", "VI"]
MS_A_KT = 1.943844
# (columna, escala): el archivo guarda round(valor * escala)
COLUMNAS = [("stp", 100), ("sherbe", 100), ("nst", 100), ("vgp", 100), ("hslc", 1),
            ("mlcape", 1), ("mucape", 1), ("mlcape3", 1), ("mlcin", 1), ("mllcl", 1),
            ("srh500", 1), ("ebsmu_kt", 1), ("shr01_kt", 1), ("bwd06_kt", 1), ("lr01", 10),
            ("t850", 10), ("w850_kt", 1), ("dZ_km", 10), ("dT", 10), ("dT_oisst", 10)]
NCEI = "https://www.ncei.noaa.gov/data/sea-surface-temperature-optimum-interpolation/v2.1/access/avhrr"
CAB = {"User-Agent": "MeteoIA/1.0 (trombasmarinas.cl)"}


def oisst(fecha, caja=(-83.0, -68.0, -50.0, -30.0), dias=4):
    """Campo OISST v2.1 más reciente hasta `fecha` (final o preliminar). Devuelve (lat, lon, sst, etiqueta) o None."""
    try:
        import h5py
        abrir = lambda b: h5py.File(io.BytesIO(b), "r")  # noqa: E731
    except ImportError:            # en el Mac del WRF hay netCDF4 y no h5py
        from netCDF4 import Dataset
        abrir = lambda b: Dataset("oisst.nc", memory=b)  # noqa: E731
    for k in range(dias):
        d = fecha - timedelta(days=k)
        for suf in ("", "_preliminary"):
            try:                         # urllib: el venv del Mac del WRF no tiene requests
                url = f"{NCEI}/{d:%Y%m}/oisst-avhrr-v02r01.{d:%Y%m%d}{suf}.nc"
                with urllib.request.urlopen(urllib.request.Request(url, headers=CAB), timeout=90) as resp:
                    contenido = resp.read()
            except Exception:
                continue
            h = abrir(contenido)
            try:
                lat = np.asarray(h["lat"][:]); lon = np.asarray(h["lon"][:]); lon = np.where(lon > 180, lon - 360, lon)
                i = (lat >= caja[2]) & (lat <= caja[3]); j = (lon >= caja[0]) & (lon <= caja[1]); o = np.argsort(lon[j])
                v = h["sst"]
                if hasattr(v, "attrs"):    # h5py: valores crudos, se aplica la escala
                    x = np.asarray(v[0, 0])[:, j][i][:, o].astype(float)
                    fv = float(np.ravel(v.attrs["_FillValue"])[0])
                    sf = float(np.ravel(v.attrs.get("scale_factor", [1]))[0]); ao = float(np.ravel(v.attrs.get("add_offset", [0]))[0])
                    x = np.where(x == fv, np.nan, x * sf + ao)
                else:                      # netCDF4: ya viene escalado y enmascarado
                    x = np.ma.filled(v[0, 0][:, j][i][:, o].astype(float), np.nan)
            finally:
                h.close()
            return lat[i].astype(float), lon[j][o].astype(float), x, f"{d:%Y-%m-%d}{' preliminar' if suf else ''}"
    return None


def interpolar(campo, la, lo):
    """Bilineal desde la malla de OISST, con las celdas sin dato (costa) rellenadas por la válida más cercana."""
    lat, lon, S, _ = campo
    LA, LO = np.meshgrid(lat, lon, indexing="ij"); ok = np.isfinite(S); Sf = S.copy()
    if (~ok).any() and ok.any():
        pv = np.c_[LA[ok], LO[ok]]; sv = S[ok]; idx = np.argwhere(~ok)
        for k in range(0, len(idx), 2000):
            b = idx[k:k + 2000]
            d2 = (LA[b[:, 0], b[:, 1]][:, None] - pv[None, :, 0]) ** 2 + (LO[b[:, 0], b[:, 1]][:, None] - pv[None, :, 1]) ** 2
            Sf[b[:, 0], b[:, 1]] = sv[d2.argmin(1)]
    fi = (la - lat[0]) / (lat[1] - lat[0]); fj = (lo - lon[0]) / (lon[1] - lon[0])
    fuera = (fi < 0) | (fi > len(lat) - 1) | (fj < 0) | (fj > len(lon) - 1)
    i0 = np.clip(np.floor(fi).astype(int), 0, len(lat) - 2); j0 = np.clip(np.floor(fj).astype(int), 0, len(lon) - 2)
    wi = np.clip(fi - i0, 0, 1); wj = np.clip(fj - j0, 0, 1)
    v = (Sf[i0, j0] * (1 - wi) * (1 - wj) + Sf[i0 + 1, j0] * wi * (1 - wj) + Sf[i0, j0 + 1] * (1 - wi) * wj + Sf[i0 + 1, j0 + 1] * wi * wj)
    return np.where(fuera, np.nan, v)


def malla_costa(paso=0.25):
    """Puntos de una malla regular de 0,25° (la del GFS y el IFS) dentro de las zonas III a VI."""
    la, lo = np.meshgrid(np.arange(-56, -19.99, paso), np.arange(-85, -67.99, paso), indexing="ij")
    la, lo = la.ravel(), lo.ravel()
    z = zonas_geo.zona_de(la, lo, ZONAS); m = z != None  # noqa: E711
    return la[m], lo[m], [str(x) for x in z[m]]


def agregar_a_malla(q, la, lo, mla, mlo, paso=0.25):
    """Lleva índices de una malla fina (WRF) a los puntos de 0,25°: cada celda fina va al punto más cercano.
    STP y CIN toman el mínimo de la caja; NST, SHERBE, VGP y HSLC, el máximo; el resto, la media.
    Devuelve el diccionario de columnas por punto y el número de celdas finas por punto."""
    clave = lambda a, b: np.round((a + 56) / paso).astype(int) * 1000 + np.round((b + 85) / paso).astype(int)  # noqa: E731
    pos = {k: n for n, k in enumerate(clave(mla, mlo))}
    t = np.array([pos.get(k, -1) for k in clave(np.asarray(la, float), np.asarray(lo, float))]); ok = t >= 0; t = t[ok]
    N = len(mla); cnt = np.bincount(t, minlength=N).astype(float)
    def red(a, modo):
        a = np.asarray(a, float)[ok]; f = np.isfinite(a)
        if modo == "media":
            s = np.bincount(t[f], a[f], N); c = np.bincount(t[f], minlength=N)
            with np.errstate(all="ignore"):
                return np.where(c > 0, s / np.maximum(c, 1), np.nan)
        out = np.full(N, np.inf if modo == "min" else -np.inf)
        (np.minimum if modo == "min" else np.maximum).at(out, t[f], a[f])
        return np.where(np.isfinite(out), out, np.nan)
    modos = {"stp": "min", "mlcin": "min", "nst": "max", "sherbe": "max", "vgp": "max", "hslc": "max"}
    claves = ["stp", "sherbe", "nst", "vgp", "hslc", "mlcape", "mucape", "mlcape3", "mlcin", "mllcl", "srh500", "ebsmu",
              "shr01", "bwd06", "lr01", "t850", "w850", "dZ", "dT"]
    return {k: red(q[k], modos.get(k, "media")) for k in claves}, cnt


class Exportador:
    def __init__(self, modelo, corrida, fuente, destino=None, archivar=True, archivo_dir=None):
        self.modelo, self.corrida, self.fuente = modelo, corrida, fuente
        self.destino = Path(destino) if destino else RAIZ / "data"; self.archivar = archivar
        self.archivo_dir = Path(archivo_dir) if archivo_dir else RAIZ / "archivo_indices"
        self.sel = None; self.plazos = []; self.sst = None; self.sst_txt = None; self.n_mar = None
        try:
            c = oisst(datetime.strptime(corrida, "%Y-%m-%dT%HZ"))
            if c:
                self.campo, self.sst_txt = c, c[3]
        except Exception as e:  # noqa: BLE001  (sin OISST se guarda igual, con ΔT_oisst vacío)
            print(f"  índices costa: sin OISST ({type(e).__name__}: {e})")

    def agregar(self, fhr, valida, q, la, lo):
        la = np.asarray(la, float); lo = np.asarray(lo, float)
        if getattr(self, "fijo", False):
            pass
        elif self.sel is None or self.n_mar != la.size:
            z = zonas_geo.zona_de(la, lo, ZONAS)
            self.sel = np.where(z != None)[0]  # noqa: E711
            self.n_mar = la.size
            self.lat = la[self.sel]; self.lon = lo[self.sel]; self.zona = [str(x) for x in z[self.sel]]
            if getattr(self, "campo", None) is not None:
                self.sst = interpolar(self.campo, self.lat, self.lon)
        s = self.sel
        g = lambda k: np.asarray(q[k], float)[s]  # noqa: E731
        t850 = g("t850"); t850 = np.where(t850 > 150, t850 - 273.15, t850)   # el motor de índices la entrega en K
        col = {"stp": g("stp"), "sherbe": g("sherbe"), "nst": g("nst"), "vgp": g("vgp"), "hslc": g("hslc"),
               "mlcape": g("mlcape"), "mucape": g("mucape"), "mlcape3": g("mlcape3"), "mlcin": g("mlcin"), "mllcl": g("mllcl"),
               "srh500": g("srh500"), "ebsmu_kt": g("ebsmu") * MS_A_KT, "shr01_kt": g("shr01") * MS_A_KT,
               "bwd06_kt": g("bwd06") * MS_A_KT, "lr01": g("lr01"), "t850": t850, "w850_kt": g("w850"),
               "dZ_km": g("dZ"), "dT": g("dT"),
               "dT_oisst": (self.sst - t850) if self.sst is not None else np.full(s.size, np.nan)}
        datos = [[None if not np.isfinite(v) else int(round(float(v) * e)) for v in col[c]] for c, e in COLUMNAS]
        self.plazos.append({"fhr": int(fhr), "valida": valida, "datos": datos})

    def fijar_puntos(self, lat, lon, zona):
        """Puntos fijos (malla de 0,25°) para modelos cuyos índices se agregan antes de exportar (WRF)."""
        self.fijo = True; self.lat = np.asarray(lat, float); self.lon = np.asarray(lon, float); self.zona = list(zona)
        self.sel = np.arange(self.lat.size)
        if getattr(self, "campo", None) is not None:
            self.sst = interpolar(self.campo, self.lat, self.lon)

    def guardar(self):
        if not self.plazos:
            return None
        self.plazos.sort(key=lambda p: p["fhr"])
        out = {"version": 1, "modelo": self.modelo, "corrida": self.corrida, "fuente": self.fuente,
               "generado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "zonas": ZONAS,
               "tsm_oisst": self.sst_txt, "lat": [round(float(x), 3) for x in self.lat], "lon": [round(float(x), 3) for x in self.lon],
               "zona": self.zona, "columnas": [c for c, _ in COLUMNAS], "escala": [e for _, e in COLUMNAS], "plazos": self.plazos,
               "nota": "Todas las celdas de mar de las zonas III a VI, sin filtro de umbral. ΔT = TSM del modelo − T850; "
                       "ΔT_oisst = TSM de NOAA OISST v2.1 − T850."}
        txt = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
        self.destino.mkdir(parents=True, exist_ok=True)
        ruta = self.destino / f"indices_costa_{self.modelo}.json"
        ruta.write_text(txt, encoding="utf-8")
        extra = ""
        if self.archivar:
            arch = self.archivo_dir; arch.mkdir(parents=True, exist_ok=True)
            gz = arch / f"indices_costa_{self.modelo}_{self.corrida.replace('-', '').replace(':', '')}.json.gz"
            gz.write_bytes(gzip.compress(txt.encode("utf-8"), 9)); extra = f" ({gz.stat().st_size / 1e6:.2f} MB comprimido)"
        print(f"  índices costa {self.modelo}: {len(self.lat)} celdas × {len(self.plazos)} plazos · OISST {self.sst_txt} · "
              f"{ruta.stat().st_size / 1e6:.1f} MB{extra}")
        return ruta
