"""Perfiles verticales en los puntos piloto, para el Skew-T y la hodógrafa de la pestaña Comparar modelos.

Cada script de modelo llama a Perfiles.agregar justo después de trombas_indices.calcular: el motor deja en
trombas_indices.ULTIMA las entradas de esa llamada (niveles de presión y superficie), alineadas con las celdas la, lo.
En cada punto piloto se toma el punto de mar más cercano (dentro de MAX_KM) y se guardan sus niveles sobre la
superficie: presión, altura, temperatura, punto de rocío y viento. Escribe data/perfiles_<modelo>.json.
"""
import json
import math
from pathlib import Path

import numpy as np

import trombas_indices as ti
from series_puntos import MAX_KM, SITIOS

RAIZ = Path(__file__).resolve().parents[1]
MS_A_KT = 1.943844


def _r(v, d):
    v = float(v)
    return None if not math.isfinite(v) else round(v, d)


class Perfiles:
    def __init__(self, modelo, corrida, fuente, destino=None):
        self.modelo, self.corrida, self.fuente = modelo, corrida, fuente
        self.destino = Path(destino) if destino else RAIZ / "data"
        self.mejor = {}          # (sitio, fhr) -> (distancia, dict del perfil)

    def agregar(self, fhr, valida, q, la, lo):
        ent = ti.ULTIMA
        if ent is None:
            return
        p, psfc, zsfc, t2, td2, u10, v10, gh, tt, rh, uu, vv = ent
        la = np.asarray(la, float); lo = np.asarray(lo, float)
        if la.size != np.asarray(psfc).size:
            return
        for sid, _, la0, lo0 in SITIOS:
            c = np.cos(np.radians(la0))
            d = 111.2 * np.hypot(la - la0, (lo - lo0) * c)
            k = int(np.nanargmin(d)); dk = float(d[k])
            if dk > MAX_KM:
                continue
            clave = (sid, int(fhr))
            if clave in self.mejor and self.mejor[clave][0] <= dk:
                continue
            ps = float(psfc[k])
            e = np.asarray(rh[k], float) / 100.0 * ti.es_hpa(np.asarray(tt[k], float))
            td = ti.td_de_w(ti.EPS * e / np.maximum(p - e, 1e-3), p)
            niv = []
            for j, pj in enumerate(p):
                if pj >= ps - 1 or not np.isfinite(tt[k][j]):
                    continue
                niv.append([_r(pj, 0), _r(gh[k][j] - zsfc[k], 0), _r(tt[k][j] - 273.15, 1),
                            _r(min(td[j], tt[k][j]) - 273.15, 1), _r(uu[k][j] * MS_A_KT, 1), _r(vv[k][j] * MS_A_KT, 1)])
            g = lambda n, f=1.0, dd=0: _r(np.asarray(q[n], float)[k] * f, dd) if n in q else None  # noqa: E731
            self.mejor[clave] = (dk, {
                "fhr": int(fhr), "valida": valida, "lat": _r(la[k], 3), "lon": _r(lo[k], 3), "dist_km": _r(dk, 1),
                "sup": [_r(ps, 1), 0, _r(t2[k] - 273.15, 1), _r(min(td2[k], t2[k]) - 273.15, 1),
                        _r(u10[k] * MS_A_KT, 1), _r(v10[k] * MS_A_KT, 1)],
                "niv": niv,
                "ind": {"mlcape": g("mlcape"), "mlcin": g("mlcin"), "mucape": g("mucape"), "mllcl": g("mllcl"),
                        "el": g("el"), "srh500": g("srh500"), "bwd06_kt": g("bwd06", MS_A_KT), "shr01_kt": g("shr01", MS_A_KT),
                        "lr01": g("lr01", 1, 1), "nst": g("nst", 1, 2), "stp": g("stp", 1, 2),
                        "bk_u": g("bk_u", MS_A_KT, 1), "bk_v": g("bk_v", MS_A_KT, 1)}})

    def como_dict(self):
        sitios = {}
        for (sid, _), (_, perf) in sorted(self.mejor.items(), key=lambda x: (x[0][0], x[0][1])):
            sitios.setdefault(sid, []).append(perf)
        return {"modelo": self.modelo, "corrida": self.corrida, "fuente": self.fuente,
                "columnas": ["p_hpa", "z_m", "t_c", "td_c", "u_kt", "v_kt"], "sitios": sitios}

    def guardar(self):
        if not self.mejor:
            return None
        sitios = {}
        for (sid, _), (_, perf) in sorted(self.mejor.items(), key=lambda x: (x[0][0], x[0][1])):
            sitios.setdefault(sid, []).append(perf)
        out = {"modelo": self.modelo, "corrida": self.corrida, "fuente": self.fuente,
               "columnas": ["p_hpa", "z_m", "t_c", "td_c", "u_kt", "v_kt"], "sitios": sitios}
        self.destino.mkdir(parents=True, exist_ok=True)
        ruta = self.destino / f"perfiles_{self.modelo}.json"
        ruta.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"  perfiles {self.modelo}: {len(sitios)} sitios · {ruta.stat().st_size / 1e3:.0f} kB")
        return ruta
