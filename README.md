# Trombas marinas · MeteoIA

Página experimental dedicada a las trombas marinas en la costa de Chile (zonas III a VI del Cuadro "F", subdivisión nacional de METAREA XV). Es un proyecto sin fines de lucro asociado a [MeteoIA](https://meteoia.cl).

**No constituye aviso.** Los avisos oficiales los emite el Servicio Meteorológico de la Armada en [meteoarmada.directemar.cl](https://meteoarmada.directemar.cl).

## Contenido

| Sección | Qué muestra | Script | Archivo |
|---|---|---|---|
| Probabilidad por zona | Porcentaje de miembros del ensamble (GEFS 0,5°, 31 miembros; ECMWF ENS 0,25°, 50 miembros) en que algún punto de mar de la zona supera STP ≤ −0,1, alto cizalle con CAPE bajo (HSLC) o NST > 1, por día y cada 6 h, a 72 h | `scripts/trombas_ens.py`, `scripts/trombas_ens_ecmwf.py` | `data/trombas_prob.json`, `data/trombas_prob_ecmwf.json` |
| Detalle por celda | Celdas de 0,25° sobre umbral en la corrida más reciente del GFS y del ECMWF IFS, cada 3 h hasta 72 h, con sus ingredientes | `scripts/trombas.py`, `scripts/trombas_ecmwf.py` | `data/trombas.json`, `data/trombas_ecmwf.json` |
| Detalle por celda MONAN 3 km | Celdas de la malla de MONAN (12 km que se afina a 3 km sobre el golfo de Arauco) sobre umbral, mismos índices, cada 3 h. Se calcula en el computador que corre MONAN y se sube al repositorio | `scripts/trombas_monan.py` | `data/trombas_monan.json` (se sube con git) |
| Campos MONAN en el mapa | Viento a 10 m (kt, con flechas), temperatura a 2 m, CAPE y precipitación acumulada de MONAN cada 3 h, dibujados con la forma real de las celdas | `scripts/monan_campos.py` | `data/monan_campos.json` (se sube con git) |
| Ficha de un punto MONAN | Al tocar cualquier celda: viento, temperatura, CAPE, precipitación y todos los índices (STP, SHERBE, HSLC, NST, VGP, LCL, SRH, cizalle, ΔT, ΔZ, viento 850) en el plazo elegido | `scripts/trombas_monan.py` | `data/monan_indices.json` (se sube con git) |
| Avisos archivados | Qué mostraban el GFS y el ECMWF IFS en el área de cada aviso de trombas: al emitir, durante la vigencia y en un día de referencia 7 días antes (ECMWF desde julio de 2026, lo que conserva su archivo abierto) | `scripts/trombas_avisos.py` | `data/trombas_avisos.json` (se acumula en el repositorio) |
| Trombas observadas | Catálogo de trombas marinas y lacustres observadas (no avisos): une el catálogo científico de Bastías-Curivil et al. (hasta mayo de 2025) con registros de prensa de 2021 a 2026; cada evento con fuente, nivel de respaldo y cruce con los avisos archivados. Se muestra en la pestaña "Observadas" (tabla, reparto por mes y capa del mapa) y es la base para calibrar umbrales | `scripts/` — (curado a mano) | `data/trombas_eventos.json` |
| Verificación de los avisos | Cruce de los avisos archivados con el catálogo de trombas observadas: probabilidad de detección (POD) con intervalo, fracción del tiempo bajo aviso, anticipación y motivo de cada tromba que quedó fuera. No calcula tasa de falsa alarma, porque un aviso sin tromba observada no es una falsa alarma | `scripts/verificar_avisos.py` | `data/verificacion_avisos.json` |
| Fuego y humo (pestaña) | Solo en tierra de las zonas III a VI: focos de calor VIIRS 375 m de NASA FIRMS (24 h) agrupados, con meteorología de incendio de Open-Meteo y sentido del humo; factor 30-30-30 y MP2,5 / AOD del pronóstico CAMS en 20 ciudades (hoy y 3 días), comparado con el DS N° 12/2011. Trasladado desde MeteoIA. Si existe el secreto `FIRMS_MAP_KEY` usa la API de área de FIRMS; si no, los archivos públicos de Sudamérica | `scripts/fuego.py` | `data/fuego.json` (área: `data/geo/tierra_III_VI.json`) |
| Pronósticos (pestaña) | Pronóstico escrito de diez bahías, de Constitución a Corral, con el vocabulario de los pronósticos de bahía de la Armada. No es oficial. Sale del WRF propio (viento, racha, nubosidad, visibilidad, lluvia, situación sinóptica), GFS-Wave (mar oceánico) y SWAN (mar en bahía, todas menos Corral). Lo genera el equipo que corre el WRF, después de cada corrida | `scripts/pronosticos_wrf.py` | `meteoia.cl/data/nubes_mia/trombas/pronosticos_wrf.json` |
| SWAN (pestaña) | Mapa y tabla del oleaje del SWAN propio de MeteoIA (piloto en validación): costa central, Valparaíso, Constitución, Talcahuano, golfo de Arauco y Lebu, Puerto Saavedra y Mehuín | `assets/swan.js` (los datos los genera `scripts/swan/` de meteo_naval) | `meteoia.cl/data/nubes_mia/swan/` |
| Ficha técnica | Mecanismos, índices, umbrales y referencias | — | `assets/trombas.js` |

Los índices se calculan en `scripts/trombas_indices.py` (validado contra MetPy). Los avisos anteriores a 2026-11 están en `data/trombas_avisos_historicos.json` (lista curada: oficiales y de prensa que citan al CMM).

## Actualización

GitHub Actions (`.github/workflows/actualizar.yml`) corre cada hora y en cada cambio de la página o los scripts. Cada script trabaja solo cuando hay corrida nueva o aviso nuevo; si falla, se mantiene el archivo anterior. Los avisos vigentes se leen de `https://meteoia.cl/data/avisos.json`.

## MONAN 3 km

MONAN (Model for Ocean-laNd-Atmosphere predictioN, INPE/CPTEC; núcleo MPAS) se corre fuera de GitHub Actions, en un computador propio, con una malla regional de resolución variable: 12 km en un círculo de 450 km y 3 km hasta unos 70 km del golfo de Arauco. Condiciones iniciales y de borde: GFS 0,25°. `scripts/trombas_monan.py` lleva cada columna a los mismos niveles de presión que `trombas.py` y usa `trombas_indices.py`, de modo que GFS, ECMWF y MONAN se comparan con el mismo método. No hay ensamble, así que no hay probabilidad por zona.

## Umbrales y fuentes

- STP (hemisferio sur) ≤ −0,1: Marín et al. (2024), *Monthly Weather Review*, 152(8). doi:10.1175/MWR-D-23-0249.1
- HSLC (SHERBE ≥ 1, cizalle efectivo > 18 m/s, MUCAPE < 1000 J/kg): Marín et al. (2026), *Atmospheric Research*, 344, 109331. doi:10.1016/j.atmosres.2026.109331
- NST > 1: SPC/NWS, sin validación en Chile.

Los umbrales provienen de tornados sobre tierra y no están calibrados para trombas. El archivo de avisos existe precisamente para ir calibrándolos.

## Datos

NOAA/NCEP: GFS 0,25° y GEFS 0,5° (NOMADS y archivo en AWS). ECMWF: IFS y ENS 0,25° de sus datos abiertos en AWS (licencia CC-BY-4.0, atribución visible en la página; `scripts/ecmwf_datos.py` baja solo los mensajes necesarios). ECMWF publica 1000, 925 y 850 hPa bajo 700 hPa y no publica TSM (ΔT usa la temperatura de piel). Límites de zonas: `data/geo/metarea.json`. Tierra: `data/geo/land.json`. Territorio de las zonas III a VI para fuego y humo: `data/geo/tierra_III_VI.json` (límites regionales de Natural Earth recortados entre 33°01,8′ S y 48° S, prolongando hacia el interior los paralelos que separan las zonas; sin Juan Fernández). Fuego y humo: NASA FIRMS (VIIRS 375 m, LANCE), Open-Meteo (CC BY 4.0) y Copernicus CAMS.

El catálogo de trombas observadas incorpora datos de Bastías-Curivil, C., Rondanelli, R., Vicencio, J., Matus, F., Caballero, V., Muñoz, F., Barraza, J., Campos, D., Valenzuela, R., de la Maza, A., Campos, J. y Trobok, I. (2025): *Tornadoes and Waterspouts in Chile / Tornados y Trombas en Chile*, figshare, versión 5, [doi:10.6084/m9.figshare.25119566](https://doi.org/10.6084/m9.figshare.25119566), licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), con financiamiento FONDAP/ANID 1523A0002. Los eventos posteriores a mayo de 2025 y las correcciones de posición son propios y están marcados evento por evento. La licencia permite el uso con atribución; la atribución está en este archivo, en `data/trombas_eventos.json` y al pie de la página.
