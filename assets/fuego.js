// ============================ Fuego y humo en tierra, zonas III a VI ============================
// Trasladado desde MeteoIA (meteo_naval/build/fuego.js) y limitado al territorio de las zonas III a VI del Cuadro "F"
// (data/geo/tierra_III_VI.json). Lee data/fuego.json (scripts/fuego.py): focos de calor VIIRS 375 m de NASA FIRMS (24 h) agrupados, meteorología de
// incendio de Open-Meteo en cada grupo y en ciudades (factor 30-30-30) y MP2,5 / AOD del pronóstico global CAMS.
// Detección satelital y pronóstico de modelo: no reemplaza la información oficial de CONAF, SENAPRED ni la autoridad sanitaria.
function crearCapaFuego(L, map, escapar, contenedor) {
  contenedor = contenedor || document.getElementById('mapWrap');
  const grupo = L.layerGroup(), capaNombres = L.layerGroup(), capaGrupos = L.layerGroup(), capaPixeles = L.layerGroup(), capaCiudades = L.layerGroup(), capaArea = L.layerGroup();
  let areaCargada = false;
  if (!map.getPane('fuegoPane')) { const p = map.createPane('fuegoPane'); p.style.zIndex = 450; }
  if (!map.getPane('fuegoAreaPane')) { const p = map.createPane('fuegoAreaPane'); p.style.zIndex = 402; p.style.pointerEvents = 'none'; }
  const panel = document.createElement('section'); panel.className = 'uv-panel fuego-panel'; panel.hidden = true;
  panel.setAttribute('aria-label', 'Fuego y humo');
  panel.innerHTML = '<div class="uv-cab"><b>Fuego y humo · zonas III a VI</b><a href="https://firms.modaps.eosdis.nasa.gov/map/" target="_blank" rel="noopener noreferrer">FIRMS ↗</a></div>' +
    '<p class="fuego-etq">Solo en tierra, de Valparaíso a San Pedro · detección satelital y modelo · no reemplaza a CONAF ni a SENAPRED</p>' +
    '<p class="uv-estado" role="status">Cargando…</p>' +
    '<p class="fuego-reg"></p>' +
    '<div class="fuego-ver"><label><input type="checkbox" class="fuego-chk-focos" checked> Focos (24 h)</label>' +
    '<label><input type="checkbox" class="fuego-chk-ciu" checked> Ciudades: humo y 30-30-30</label></div>' +
    '<div class="fuego-dias" role="group" aria-label="Día del pronóstico"></div>' +
    '<div class="fuego-ley"></div>' +
    '<p class="fuego-alerta"></p>' +
    '<p class="uv-ayuda">Junto a cada grupo va la comuna y su FRP máx. Pulsa un grupo de focos o una ciudad para ver el detalle. Con acercamiento aparecen más nombres y se dibuja cada píxel detectado.</p>' +
    '<details><summary>Fuente y alcance</summary><div class="fuego-fuente"></div></details>';
  contenedor.appendChild(panel);
  L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
  const q = s => panel.querySelector(s);
  const estado = q('.uv-estado'), reg = q('.fuego-reg'), dias = q('.fuego-dias'), ley = q('.fuego-ley'),
    alerta = q('.fuego-alerta'), fuente = q('.fuego-fuente'), chkF = q('.fuego-chk-focos'), chkC = q('.fuego-chk-ciu');
  let datos = null, cargado = 0, dia = 0;

  const COLOR_MP = { bajo_norma: '#2e7d32', sobre_norma: '#f9a825', alerta: '#ef6c00', preemergencia: '#c62828', emergencia: '#6a1b9a' };
  const CLASES_FRP = [[200, '#b71c1c', '≥ 200 MW'], [50, '#f4511e', '50–200 MW'], [10, '#ff9800', '10–50 MW'], [0, '#ffd54f', '< 10 MW']];
  const ROSA = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const rumbo = g => ROSA[Math.round(((g % 360) + 360) % 360 / 22.5) % 16];
  const n1 = v => v == null ? '—' : String(Math.round(v * 10) / 10).replace('.', ',');
  const n0 = v => v == null ? '—' : String(Math.round(v));
  const colorFRP = v => CLASES_FRP.find(c => v >= c[0])[1];
  const gm = (v, pos, neg) => { const t = Math.round(Math.abs(v) * 600) / 10, g = Math.floor(t / 60), m = (t - g * 60).toFixed(1).replace('.', ','); return `${g}°${m.padStart(4, '0')}′ ${v < 0 ? neg : pos}`; };
  const posicion = (la, lo) => `${gm(la, 'N', 'S')} · ${gm(lo, 'E', 'W')}`;
  const horaChile = iso => new Date(iso.replace('Z', ':00Z')).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
  const fechaCorta = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', timeZone: 'UTC' }).replace(/\./g, '');
  const nivelNombre = c => { const n = (datos.niveles_mp25 || []).find(x => x.clave === c); return n ? n.nombre : 'Sin promedio diario'; };

  async function cargar() {
    if (datos && Date.now() - cargado < 15 * 60000) return pintar();
    estado.textContent = 'Cargando…';
    try {
      const r = await fetch('data/fuego.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      datos = await r.json(); cargado = Date.now();
    } catch (e) {
      datos = null; capaGrupos.clearLayers(); capaPixeles.clearLayers(); capaCiudades.clearLayers();
      reg.textContent = ''; dias.innerHTML = ''; ley.innerHTML = ''; alerta.textContent = '';
      estado.textContent = 'Aún no hay datos procesados o no se pudo leer el archivo. Se actualiza aproximadamente cada hora.';
      return;
    }
    pintar();
  }

  function fichaGrupo(g) {
    const m = g.meteo, a = m && m.actual;
    let h = `<div class="fuego-ficha"><b>${g.comuna ? 'Focos en ' + escapar(g.comuna) : 'Grupo de focos'} · zona ${escapar(g.zona || '—')} · ${escapar(g.region)}</b>` +
      (g.comunas && g.comunas.length > 1 ? `<br><small>Abarca: ${escapar(g.comunas.join(', '))}</small>` : '') + `<br><small>${posicion(g.lat, g.lon)}</small>` +
      `<p>${g.n} ${g.n === 1 ? "detección" : "detecciones"} VIIRS (${g.alta} de confianza alta) · extensión aprox. ${n1(g.extension_km)} km<br>` +
      `FRP máx. ${n1(g.frp_max)} MW · total ${n0(g.frp_total)} MW<br>` +
      `Primera ${escapar(horaChile(g.primera))} · última ${escapar(horaChile(g.ultima))} (hora de Chile)<br>` +
      `<small>Satélites: ${escapar(g.satelites.join(', '))}</small></p>`;
    if (a) {
      h += `<p><b>Ahora (modelo):</b> ${n1(a.t)} °C · HR ${n0(a.hr)} % · viento ${escapar(rumbo(a.dir))} ${n0(a.v)} km/h, rachas ${n0(a.r)} km/h<br>` +
        `<b>Humo hacia el ${escapar(rumbo(a.dir + 180))}</b> (sentido del viento en superficie)<br>` +
        `<b>Próximas 24 h:</b> máx. ${n1(m.t_max)} °C · HR mín. ${n0(m.hr_min)} % · viento máx. ${n0(m.v_max)} km/h, rachas ${n0(m.r_max)} km/h<br>` +
        (m.horas_303030 ? `<span class="fuego-303030">30-30-30: ${m.horas_303030} h, desde las ${escapar(m.primera_303030)}</span>` : '30-30-30: no se alcanza') + '</p>';
    } else h += '<p><small>Sin meteorología para este grupo.</small></p>';
    return h + '<small>Detección satelital: puede incluir quemas agrícolas o fuentes industriales.</small></div>';
  }

  function fichaCiudad(c) {
    const filas = c.dias.map((d, k) => `<tr${k === dia ? ' class="sel"' : ''}><td>${escapar(fechaCorta(d.fecha))}</td><td>${n0(d.t_max)}</td><td>${n0(d.hr_min)}</td><td>${n0(d.v_max)}</td>` +
      `<td>${d.horas_303030 ? '<span class="fuego-303030">' + d.horas_303030 + ' h</span>' : '—'}</td>` +
      `<td><i class="fuego-mp" style="background:${COLOR_MP[d.nivel] || '#9e9e9e'}"></i>${n0(d.mp25_prom)}</td><td>${n1(d.aod_max)}</td></tr>`).join('');
    return `<div class="fuego-ficha"><b>${escapar(c.nombre)}</b> <small>· zona ${escapar(c.zona || '—')}</small><br><small>${posicion(c.lat, c.lon)}</small>` +
      '<div class="fuego-tabla-env"><table class="fuego-tabla"><thead><tr><th>Día</th><th>T máx</th><th>HR mín</th><th>Viento</th><th>30-30</th><th>MP2,5</th><th>AOD</th></tr></thead>' +
      `<tbody>${filas}</tbody></table></div><small>T máx en °C · HR mín en % · viento medio máx. en km/h · 30-30: horas con 30-30-30 · MP2,5 en µg/m³ · AOD máx. 550 nm.<br>MP2,5: promedio diario del modelo CAMS (≈ 40 km), referencial frente al DS N° 12/2011. Los episodios los declara la autoridad con mediciones.</small></div>`;
  }

  function pintarCiudades() {
    capaCiudades.clearLayers();
    if (!chkC.checked) return;
    for (const c of datos.ciudades || []) {
      const d = c.dias[dia]; if (!d) continue;
      const col = COLOR_MP[d.nivel] || '#9e9e9e';
      const icono = L.divIcon({ className: 'fuego-ciu' + (d.horas_303030 ? ' f30' : ''), iconSize: [30, 20], iconAnchor: [15, 10],
        html: `<span style="background:${col}">${n0(d.mp25_prom)}</span>` });
      L.marker([c.lat, c.lon], { icon: icono, title: c.nombre, keyboard: true }).bindPopup(() => fichaCiudad(c), { maxWidth: 360, className: 'uv-popup' }).addTo(capaCiudades);
    }
    const sel = (datos.ciudades || []).map(c => ({ c, d: c.dias[dia] })).filter(x => x.d);
    const h30 = sel.filter(x => x.d.horas_303030).map(x => x.c.nombre);
    const altos = sel.filter(x => x.d.mp25_prom != null && x.d.mp25_prom >= 50).sort((a, b) => b.d.mp25_prom - a.d.mp25_prom);
    alerta.innerHTML = (h30.length ? `<b>30-30-30</b> en ${escapar(h30.join(', '))}.` : 'Ninguna ciudad alcanza el 30-30-30 ese día.') + ' ' +
      (altos.length ? `<b>MP2,5 sobre 50 µg/m³</b> (modelo): ${altos.map(x => escapar(x.c.nombre) + ' ' + n0(x.d.mp25_prom)).join(', ')}.` : 'MP2,5 modelado bajo la norma diaria en todas las ciudades.');
  }

  function pintarPixeles() {
    capaPixeles.clearLayers();
    if (!datos || !chkF.checked || map.getZoom() < 10) return;
    for (const f of datos.focos || []) L.circleMarker([f.lat, f.lon], { pane: 'fuegoPane', radius: 3, weight: 1, color: '#3b0a00', fillColor: colorFRP(f.frp), fillOpacity: 1, interactive: false }).addTo(capaPixeles);
  }

  // Nombre de la comuna y FRP máx. junto a cada grupo. Primero los más intensos; una etiqueta que se monta
  // sobre otra ya dibujada se omite (al acercar el mapa aparecen las demás). La ficha del grupo siempre tiene el nombre.
  function pintarNombres() {
    capaNombres.clearLayers();
    if (!datos || !chkF.checked) return;
    const usados = [], tam = map.getSize();
    const orden = (datos.grupos || []).filter(g => g.comuna).sort((a, b) => b.frp_max - a.frp_max || b.n - a.n);
    for (const g of orden) {
      const pt = map.latLngToContainerPoint([g.lat, g.lon]);
      if (pt.x < -50 || pt.y < -20 || pt.x > tam.x + 50 || pt.y > tam.y + 20) continue;
      const r = Math.min(22, 5 + 2 * Math.sqrt(g.n)), txt = `${g.comuna} · ${n0(g.frp_max)} MW`;
      const caja = { x0: pt.x + r + 2, y0: pt.y - 9, x1: pt.x + r + 8 + txt.length * 6.3, y1: pt.y + 9 };
      if (usados.some(u => caja.x0 < u.x1 && caja.x1 > u.x0 && caja.y0 < u.y1 && caja.y1 > u.y0)) continue;
      usados.push(caja);
      L.marker([g.lat, g.lon], { pane: 'fuegoPane', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'fuego-nom', iconSize: null, iconAnchor: [-(r + 3), 9],
          html: `<span><b>${escapar(g.comuna)}</b> · <i style="background:${colorFRP(g.frp_max)}"></i>${n0(g.frp_max)} MW</span>` }) }).addTo(capaNombres);
    }
  }

  function pintar() {
    if (!map.hasLayer(grupo) || !datos) return;
    capaGrupos.clearLayers();
    if (chkF.checked) for (const g of datos.grupos || []) {
      L.circleMarker([g.lat, g.lon], { pane: 'fuegoPane', radius: Math.min(22, 5 + 2 * Math.sqrt(g.n)), weight: 1.5, color: '#ffffff', fillColor: colorFRP(g.frp_max), fillOpacity: 0.9 })
        .bindPopup(() => fichaGrupo(g), { maxWidth: 320, className: 'uv-popup' }).addTo(capaGrupos);
    }
    pintarPixeles();
    pintarNombres();
    const ciu = datos.ciudades || [];
    if (dia >= ((ciu[0] && ciu[0].dias.length) || 0)) dia = 0;
    dias.innerHTML = ciu.length ? ciu[0].dias.map((d, k) => `<button type="button" data-k="${k}" aria-pressed="${k === dia}">${k === 0 ? 'Hoy' : escapar(fechaCorta(d.fecha))}</button>`).join('') : '';
    pintarCiudades();
    const nf = (datos.focos || []).length, ng = (datos.grupos || []).length;
    estado.textContent = `${nf} foco${nf === 1 ? '' : 's'} en ${ng} grupo${ng === 1 ? '' : 's'} (últimas 24 h) · actualizado ${horaChile(datos.generado)}`;
    reg.innerHTML = nf ? '<b>Por zona:</b> ' + (datos.por_zona || []).map(([z, n]) => `${escapar(z)} ${n}`).join(' · ') +
      ((datos.por_comuna || []).length ? '<br><b>Por comuna:</b> ' + datos.por_comuna.slice(0, 8).map(([c, n]) => `${escapar(c)} ${n}`).join(' · ') : '') +
      '<br><b>Por región:</b> ' + (datos.por_region || []).slice(0, 6).map(([r, n]) => `${escapar(r)} ${n}`).join(' · ') : 'Sin focos detectados en tierra de las zonas III a VI.';
    ley.innerHTML = '<div><b>Focos (FRP máx.)</b> ' + CLASES_FRP.map(c => `<span><i style="background:${c[1]}"></i>${c[2]}</span>`).join('') + '</div>' +
      '<div><b>MP2,5 diario (DS 12/2011)</b> ' + (datos.niveles_mp25 || []).map(n => `<span><i style="background:${COLOR_MP[n.clave]}"></i>${escapar(n.nombre)}</span>`).join('') +
      '<span><i class="f30"></i>Borde naranjo: hay horas con 30-30-30</span></div>';
    const e = datos.estado || {}, fi = e.firms || {};
    const sats = Object.entries(fi.satelites || {}).map(([s, v]) => `${s}: ${v}`).join(', ');
    fuente.innerHTML = `<p><b>Focos:</b> NASA FIRMS, VIIRS 375 m (${escapar(fi.fuente || '—')}; ${escapar(sats)}). Cada foco es el centro de un píxel de 375 m; ` +
      `se descartan los de confianza baja (${fi.descartados_conf_baja || 0} en esta corrida) y los que caen fuera del territorio de las zonas III a VI. Los focos a menos de ${n1(datos.criterios && datos.criterios.agrupacion_km)} km forman un grupo. ` +
      'Una detección puede ser fuego, humo caliente, quema agrícola o una fuente industrial fija; la nubosidad densa impide detectar.</p>' +
      '<p><b>Meteorología:</b> Open-Meteo (CC BY 4.0), mejor combinación de modelos. Factor 30-30-30: temperatura sobre 30 °C, humedad relativa bajo 30 % y viento medio sobre 30 km/h en la misma hora; ' +
      'criterio de divulgación usado por CONAF, no un índice oficial. CONAF advierte que hay incendios de rápida propagación sin cumplirlo.</p>' +
      '<p><b>Humo:</b> MP2,5 y espesor óptico de aerosoles (AOD 550 nm) del pronóstico global CAMS de Copernicus, vía Open-Meteo, resolución ≈ 0,4°. ' +
      'El promedio diario (con al menos 18 h modeladas) se compara con el DS N° 12/2011 del Ministerio del Medio Ambiente: norma diaria 50 µg/m³; Alerta 80–109, Preemergencia 110–169, Emergencia 170 o más. ' +
      'Un modelo de 40 km no resuelve el humo de un incendio pequeño ni la contaminación local por leña.</p>' +
      '<p><b>Área:</b> territorio de las zonas III a VI del Cuadro "F" (33°01,8′ S a 48° S), prolongando hacia el interior los paralelos que separan las zonas en la costa (III hasta 35°19,8′ S, IV hasta 38°22,2′ S, V hasta 41°48′ S). Sombreado naranjo en el mapa. Límites regionales: Natural Earth. Comuna de cada foco: límites comunales de la BCN, simplificados.</p>' +
      `<p>Procesado: ${escapar(horaChile(datos.generado))} (hora de Chile).</p>`;
  }

  dias.addEventListener('click', e => { const b = e.target.closest('button[data-k]'); if (!b) return; dia = +b.dataset.k; dias.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(+x.dataset.k === dia))); pintarCiudades(); });
  chkF.addEventListener('change', pintar); chkC.addEventListener('change', pintarCiudades);
  const alZoom = () => { pintarPixeles(); pintarNombres(); };
  capaArea.addTo(grupo); capaGrupos.addTo(grupo); capaNombres.addTo(grupo); capaPixeles.addTo(grupo); capaCiudades.addTo(grupo);
  // Área cubierta: tierra de las zonas III a VI, sombreada suave para no tapar los focos
  function cargarArea() {
    if (areaCargada) return; areaCargada = true;
    fetch('data/geo/tierra_III_VI.json').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(g => {
      L.geoJSON(g, { pane: 'fuegoAreaPane', interactive: false, style: { stroke: false, fillColor: '#ff8a50', fillOpacity: 0.1 } }).addTo(capaArea);
    }).catch(() => { areaCargada = false; });
  }
  grupo.on('add', () => { panel.hidden = false; map.on('zoomend', alZoom); map.on('moveend', pintarNombres); cargarArea(); cargar(); });
  grupo.on('remove', () => { panel.hidden = true; map.off('zoomend', alZoom); map.off('moveend', pintarNombres); map.closePopup(); });
  return grupo;
}
