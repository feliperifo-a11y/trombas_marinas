// Pestaña SWAN: oleaje del SWAN propio de MeteoIA (piloto en validación), que corre en el mismo equipo después del WRF.
// Lee https://meteoia.cl/data/nubes_mia/swan/: <malla>/indice.json y un binario por plazo (un byte por valor, campos
// consecutivos, filas de norte a sur, 255 = tierra), y las series por bahía de puntos*.json. Las mallas se emparejan por fecha
// válida, porque cada zona puede venir de una corrida distinta. Usa ww3Rumbo y ww3Fecha de ecmwf_viento.js.
const SWAN_BASE = window.SWAN_URL || 'https://meteoia.cl/data/nubes_mia/swan/';
const SWAN_COLORES = [[0, 0x1b2a8f], [0.5, 0x1f5fd1], [1, 0x1e9be0], [1.5, 0x22c3c3], [2, 0x3ccf72], [2.5, 0x9be04a], [3, 0xe8e43a],
  [4, 0xf6a623], [5, 0xee5a24], [6, 0xd0202f], [7, 0xa3157a], [8, 0x6a1b9a]];
function swanRgb(h) {
  const T = SWAN_COLORES, x = Math.max(0, Math.min(8, h));
  let i = 1; while (i < T.length - 1 && x > T[i][0]) i++;
  const [a, p] = T[i - 1], [b, q] = T[i], f = (x - a) / (b - a);
  return [16, 8, 0].map(s => Math.round((p >> s & 255) * (1 - f) + (q >> s & 255) * f));
}
function crearCapaSWAN(L, map, escapar, contenedor, lista) {
  // De abajo hacia arriba: donde dos mallas se cruzan manda la última. La de Arauco va sobre la de Talcahuano porque su borde
  // oeste está más mar afuera; el de Talcahuano (73,44° W) cae cerca de la isla Santa María y da menos ola en ese sector.
  const MALLAS = ['regional', 'constitucion', 'talcahuano', 'arauco', 'saavedra', 'mehuin', 'valparaiso', 'bahia_concepcion'];
  const ZONAS = [['Todo', null], ['Costa central', 'regional'], ['Valparaíso', 'valparaiso'], ['Constitución', 'constitucion'], ['Talcahuano', 'talcahuano'],
    ['Golfo de Arauco y Lebu', 'arauco'], ['Puerto Saavedra', 'saavedra'], ['Mehuín', 'mehuin']];
  const PUNTOS = ['puntos.json', 'puntos_talcahuano.json', 'puntos_sur.json'];
  const grupo = L.layerGroup(), flechas = L.layerGroup().addTo(map);
  MALLAS.forEach((m, k) => { map.createPane('swan' + k).style.zIndex = 405 + k; });
  const pf = map.createPane('swanFlechas'); pf.style.zIndex = 420; pf.style.pointerEvents = 'none';
  const panel = document.createElement('section'); panel.className = 'uv-panel swan-panel'; panel.setAttribute('aria-label', 'Control del oleaje SWAN');
  panel.innerHTML = '<div class="uv-cab"><b>Oleaje SWAN · piloto</b><span class="swan-etq">En validación</span></div>' +
    '<p class="uv-estado" role="status">Cargando la corrida…</p><div class="uv-tiempo" hidden>' +
    '<label>Zona<select class="swan-zona" aria-label="Ir a una zona"></select></label>' +
    '<label>Fecha del pronóstico (hora de Chile)<select class="swan-fecha" aria-label="Fecha del pronóstico"></select></label>' +
    '<div class="uv-botones"><button type="button" class="uv-anterior" aria-label="Fecha anterior">◀</button><button type="button" class="uv-play">Reproducir</button><button type="button" class="uv-siguiente" aria-label="Fecha siguiente">▶</button></div>' +
    '<input class="uv-slider" type="range" min="0" step="1" value="0" aria-label="Avance de la corrida">' +
    '<div class="uv-escala swan-escala" aria-label="Altura significativa de 0 a 8 metros o más"></div>' +
    '<div class="uv-marcas"><span>0 m</span><span>2</span><span>4</span><span>6</span><span>8+ m</span></div>' +
    '<label class="ww3-op"><input type="checkbox" checked> Flechas: hacia dónde avanza la ola</label><p class="uv-ayuda swan-nota"></p></div>';
  contenedor.appendChild(panel);
  L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
  const q = s => panel.querySelector(s), estado = q('.uv-estado'), selF = q('.swan-fecha'), selZ = q('.swan-zona'), slider = q('.uv-slider'), play = q('.uv-play'), chk = q('.ww3-op input'), nota = q('.swan-nota');
  let idx = {}, campos = {}, fechas = [], n = 0, timer = null, token = 0, series = [], firma = '';
  const capas = {}, cache = new Map();
  const visible = () => contenedor.offsetParent !== null;
  const detener = () => { clearInterval(timer); timer = null; play.textContent = 'Reproducir'; };
  const caja = I => [[I.lat0 + I.dlat * (I.nlat - 1), I.lon0], [I.lat0, I.lon0 + I.dlon * (I.nlon - 1)]];
  function valor(m, c, i, j) {
    const I = idx[m], k = I.campos.findIndex(x => x.clave === c); if (k < 0) return NaN;
    const b = campos[m][k * I.nlat * I.nlon + i * I.nlon + j];
    return b === I.sin_dato ? NaN : b / I.campos[k].escala;
  }
  function hsEn(m, lat, lon) {
    const I = idx[m], fi = (I.lat0 - lat) / -I.dlat, fj = (lon - I.lon0) / I.dlon, i = Math.floor(fi), j = Math.floor(fj);
    if (i < 0 || j < 0 || i >= I.nlat - 1 || j >= I.nlon - 1) return NaN;
    const a = fi - i, b = fj - j; let s = 0, w = 0;
    for (const [di, dj, p] of [[0, 0, (1 - a) * (1 - b)], [0, 1, (1 - a) * b], [1, 0, a * (1 - b)], [1, 1, a * b]]) {
      const v = valor(m, 'hs', i + di, j + dj); if (!isNaN(v)) { s += v * p; w += p; }
    }
    return w >= 0.5 ? s / w : NaN;
  }
  const armada = h => { let r = ''; for (const e of Object.values(idx)[0].escala_armada) if (h >= e.desde) r = e.estado; return r; };
  const m1 = x => isNaN(x) || x == null ? '–' : x.toFixed(1).replace('.', ',') + ' m';
  const seg = x => isNaN(x) || x == null ? '–' : Math.round(x) + ' s', rumbo = d => isNaN(d) || d == null ? '–' : ww3Rumbo(d) + ' (' + Math.round(d) + '°)';
  function pintar(m) {
    const I = idx[m], [[s, o], [nn, e]] = caja(I), merc = la => Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360));
    const W = I.nlon * 2, yN = merc(nn), yS = merc(s), H = Math.round(W * (yN - yS) / ((e - o) * Math.PI / 180));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      const lat = Math.atan(Math.sinh(yN - (y + 0.5) / H * (yN - yS))) * 180 / Math.PI;
      for (let x = 0; x < W; x++) {
        const h = hsEn(m, lat, o + (x + 0.5) / W * (e - o)); if (isNaN(h)) continue;
        const c = swanRgb(h), k = (y * W + x) * 4; img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    if (capas[m]) capas[m].setUrl(cv.toDataURL());
    else capas[m] = L.imageOverlay(cv.toDataURL(), caja(I), { pane: 'swan' + MALLAS.indexOf(m), opacity: 0.88,
      attribution: 'Oleaje: SWAN piloto MeteoIA (borde NOAA GFS-Wave, viento WRF propio)' }).addTo(grupo);
  }
  const mallaEn = (lat, lon) => MALLAS.slice().reverse().find(m => campos[m] && !isNaN(hsEn(m, lat, lon)));
  function pintarFlechas() {
    flechas.clearLayers();
    if (!chk.checked || !map.hasLayer(grupo)) return;
    const b = map.getBounds().pad(0.05), z = map.getZoom();
    for (const m of MALLAS) {
      if (!campos[m]) continue;
      const I = idx[m], ppx = 256 * 2 ** z / 360;
      if (m !== 'regional' && I.dlon * I.nlon * ppx < 40) continue;                  // malla de menos de 40 px: sin flechas
      const pj = Math.max(1, Math.round(44 / (ppx * I.dlon))), pi = Math.max(1, Math.round(36 / (ppx * -I.dlat)));
      for (let i = pi >> 1; i < I.nlat; i += pi) for (let j = pj >> 1; j < I.nlon; j += pj) {
        const lat = I.lat0 + I.dlat * i, lon = I.lon0 + I.dlon * j;
        if (!b.contains([lat, lon])) continue;
        const h = valor(m, 'hs', i, j), d = valor(m, 'dm', i, j); if (isNaN(h) || isNaN(d)) continue;
        const top = mallaEn(lat, lon); if (top && top !== m) continue;
        const l = 9 + Math.min(h, 8) * 1.6;
        L.marker([lat, lon], { pane: 'swanFlechas', interactive: false, keyboard: false, icon: L.divIcon({ className: 'ww3-flecha', iconSize: [0, 0],
          html: `<svg width="30" height="30" viewBox="-15 -15 30 30" style="transform:rotate(${(d + 180) % 360}deg)"><path d="M0 ${l / 2}V${-l / 2}M-4 ${-l / 2 + 5}L0 ${-l / 2}L4 ${-l / 2 + 5}"/></svg>` }) }).addTo(flechas);
      }
    }
  }
  function ficha(e) {
    if (!fechas.length) return;
    const { lat, lng } = e.latlng, m = mallaEn(lat, lng); if (!m) return;
    const I = idx[m], i = Math.round((I.lat0 - lat) / -I.dlat), j = Math.round((lng - I.lon0) / I.dlon), v = c => valor(m, c, i, j), h = hsEn(m, lat, lng);
    const p = I.plazos.find(x => x.valido === fechas[n]);
    const partes = I.campos.some(c => c.clave === 'hw') ? `<p>Mar de viento: <b>${m1(v('hw'))}</b><br>Mar de fondo: <b>${m1(v('hsw'))}</b> · ${seg(v('tsw'))} · ${rumbo(v('dsw'))}</p>` : '';
    L.popup({ className: 'uv-popup', maxWidth: 320 }).setLatLng(e.latlng).setContent(`<div class="uv-ficha"><b>Oleaje SWAN · piloto</b> · ${escapar(ww3Fecha(fechas[n]))}` +
      `<p>Altura significativa<br><strong>${m1(h)}</strong> · ${escapar(armada(h))}</p><p>Período pico: <b>${seg(v('tp'))}</b><br>Procedencia: <b>${rumbo(v('dm'))}</b></p>${partes}` +
      (p.tendencia ? '<p>Días 6 a 10: solo tendencia, baja confianza.</p>' : '') +
      `<small>Malla ${escapar(I.nombre)}. Corrida ${escapar(I.corrida.replace('T', ' ').replace('Z', ' UTC'))}, +${p.fhr} h. Viento: ${escapar(p.viento || '–')}. Sin validar en la costa.</small></div>`).openOn(map);
  }
  function pintarLista() {
    if (!lista) return;
    const t = document.createElement('table'); t.className = 'swan-tabla';
    t.innerHTML = '<thead><tr><th>Bahía</th><th>Altura</th><th>Estado</th><th>Período</th><th>Viene del</th></tr></thead>';
    const c = t.createTBody(); let hay = 0;
    for (const p of series) {
      const s = p.serie.find(x => x.valido === fechas[n]); if (!s || s.hs == null) continue;
      hay++; const r = c.insertRow(), b = document.createElement('button');
      b.type = 'button'; b.textContent = p.nombre; b.onclick = () => map.flyTo([p.nodo.lat, p.nodo.lon], 11, { duration: 0.8 }); r.insertCell().append(b);
      for (const x of [m1(s.hs), s.estado, seg(s.tp), s.rumbo || '–']) r.insertCell().textContent = x;
    }
    const cab = document.createElement('p'); cab.className = 'swan-cuando'; cab.textContent = hay ? 'Pronóstico para el ' + ww3Fecha(fechas[n]) + ' (hora de Chile)' : 'Sin datos por bahía en esta fecha.';
    lista.replaceChildren(cab, ...(hay ? [t] : []));
  }
  async function binario(m, p) {
    const u = SWAN_BASE + m + '/' + p.archivo + '?c=' + idx[m].clave + idx[m].generado;
    if (!cache.has(u)) {
      const r = await fetch(u, { signal: AbortSignal.timeout(45000) }); if (!r.ok) throw Error(r.status);
      const b = new Uint8Array(await r.arrayBuffer()); if (b.length !== idx[m].nlat * idx[m].nlon * idx[m].campos.length) throw Error('tamaño');
      if (cache.size > 160) cache.clear();
      cache.set(u, b);
    }
    return cache.get(u);
  }
  async function mostrar(k) {
    const yo = ++token; n = (k + fechas.length) % fechas.length;
    const f = fechas[n]; selF.value = slider.value = String(n);
    estado.textContent = ww3Fecha(f) + ' · cargando…';
    const ms = MALLAS.filter(m => idx[m]);
    let fallas = 0;
    const bs = await Promise.all(ms.map(m => { const p = idx[m].plazos.find(x => x.valido === f); return p ? binario(m, p).catch(() => { fallas++; return null; }) : null; }));
    if (yo !== token) return;
    campos = {}; map.closePopup();
    ms.forEach((m, i) => { if (bs[i]) { campos[m] = bs[i]; pintar(m); } else if (capas[m]) { grupo.removeLayer(capas[m]); delete capas[m]; } });
    const p = ms.map(m => idx[m].plazos.find(x => x.valido === f)).filter(Boolean);
    estado.textContent = ww3Fecha(f) + (p.some(x => x.tendencia) ? ' · solo tendencia' : '') + (fallas ? ' · faltan zonas por cargar' : '');
    nota.textContent = ms.every(m => bs[ms.indexOf(m)]) ? 'Toca el mar para ver altura, período y dirección.' : 'En esta fecha no hay pronóstico para todas las zonas: las del sur llegan a 3 días.';
    pintarFlechas(); pintarLista();
  }
  async function cargar() {
    const pedir = async a => { const r = await fetch(SWAN_BASE + a + '?t=' + Math.floor(Date.now() / 300000), { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw Error(r.status); return r.json(); };
    const [is, ps] = await Promise.all([Promise.all(MALLAS.map(m => pedir(m + '/indice.json').catch(() => null))), Promise.all(PUNTOS.map(p => pedir(p).catch(() => null)))]);
    const nuevo = {}; MALLAS.forEach((m, k) => { if (is[k]) nuevo[m] = is[k]; });
    if (!Object.keys(nuevo).length) { if (!fechas.length) estado.textContent = 'No se pudo cargar el oleaje SWAN. Intenta más tarde.'; return; }
    const fi = Object.entries(nuevo).map(([m, I]) => m + I.generado).join(); if (fi === firma) return;
    firma = fi; const antes = fechas[n]; idx = nuevo;
    series = ps.filter(Boolean).flatMap(p => p.puntos).sort((a, b) => b.lat - a.lat);
    fechas = [...new Set(Object.values(idx).flatMap(I => I.plazos.map(p => p.valido)))].sort();
    selF.replaceChildren(...fechas.map((f, k) => new Option(ww3Fecha(f), k))); slider.max = String(fechas.length - 1);
    selZ.replaceChildren(...ZONAS.filter(([, m]) => !m || idx[m]).map(([t, m]) => new Option(t, m || '')));
    q('.uv-tiempo').hidden = false;
    const pie = document.getElementById('swanCorrida');
    if (pie) {
      const cs = [...new Set(Object.values(idx).map(I => I.corrida))].sort(), viejo = (Date.now() - new Date(cs.at(-1).replace(/T(\d\d)Z$/, 'T$1:00Z'))) / 36e5 > 48;
      pie.textContent = 'Corrida ' + cs.map(c => c.replace('T', ' ').replace('Z', ' UTC')).join(' y ') + '.' + (viejo ? ' Atención: tiene más de 48 horas, no se ha actualizado.' : '');
      pie.classList.toggle('swan-viejo', viejo);
    }
    const ya = Date.now(); let k = fechas.indexOf(antes);
    if (k < 0) k = fechas.reduce((a, f, i) => Math.abs(new Date(f) - ya) < Math.abs(new Date(fechas[a]) - ya) ? i : a, 0);
    await mostrar(k);
  }
  selF.onchange = () => { detener(); mostrar(+selF.value); }; slider.oninput = () => { detener(); mostrar(+slider.value); };
  q('.uv-anterior').onclick = () => { detener(); mostrar(n - 1); }; q('.uv-siguiente').onclick = () => { detener(); mostrar(n + 1); };
  play.onclick = () => { if (timer) return detener(); play.textContent = 'Pausar'; timer = setInterval(() => { if (visible()) mostrar(n + 1); else detener(); }, 1400); };
  selZ.onchange = () => { const I = idx[selZ.value]; grupo.irA(I ? caja(I) : null); };
  chk.onchange = pintarFlechas; map.on('moveend', pintarFlechas); map.on('click', ficha);
  grupo.irA = () => {};
  cargar(); setInterval(() => { if (visible()) cargar(); }, 30 * 60000);
  return grupo;
}
