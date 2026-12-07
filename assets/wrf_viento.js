// Viento del WRF propio (WRF 4.8.1 ARW, corrido en el Mac mini M6) tomado de MeteoIA: mismos datos de la pestaña "WRF MIA".
// Lee https://meteoia.cl/data/viento_mia/: indice.json y un PNG por dominio y plazo (componente este en el rojo, norte en el
// verde y validez en el alfa; valor = (byte / 127,5 − 1) × escala_ms, en m/s). Hay dos dominios: d02 de 3 km en la zona
// central y d01 de 12 km en el resto; en cada punto se usa el más fino que tenga dato. Se dibuja solo dentro de la máscara
// (zonas III a VI). Usa ww3Rumbo, ww3Fecha, ecmwfRgb y ecmwfBeaufort de ecmwf_viento.js (misma escala de colores).
const WRF_BASE = 'https://meteoia.cl/data/viento_mia/';
function crearCapaWRF(L, map, escapar, contenedor) {
  const grupo = L.layerGroup(), flechas = L.layerGroup(), bahiasG = L.layerGroup();
  if (!map.getPane('wrfBahiaPane')) map.createPane('wrfBahiaPane').style.zIndex = 645;
  let bahias = null;                                  // bahías del WRF propio (data/wrf_propio.json de MeteoIA)
  // Rachas por bahía: MeteoIA aprende del boletín profesional cuántos nudos suma la racha al sostenido (exceso_kt) y desde
  // qué sostenido la pone el especialista (desde_kt), en data/wrf_ia_ajuste.json. Aquí se aplica la misma regla:
  // racha = sostenido + exceso, redondeada a 5 kt, si el sostenido llega a desde_kt. Sin calibración no se estima.
  let rachasCal = {};
  const red5 = x => Math.round(x / 5) * 5;
  const rachaDe = (nombre, vel) => { const c = rachasCal[nombre]; return c && c.exceso_kt && c.desde_kt != null && vel >= c.desde_kt ? red5(vel + c.exceso_kt) : null; };
  if (!map.getPane('wrfPane')) map.createPane('wrfPane').style.zIndex = 404;
  if (!map.getPane('wrfFlechaPane')) { const p = map.createPane('wrfFlechaPane'); p.style.zIndex = 407; p.style.pointerEvents = 'none'; }
  const panel = document.createElement('section'); panel.className = 'uv-panel wrf-panel'; panel.hidden = true;
  panel.setAttribute('aria-label', 'Control de viento WRF propio');
  panel.innerHTML = '<div class="uv-cab"><b>Viento WRF propio</b><a href="https://meteoia.cl/ia.html" target="_blank" rel="noopener noreferrer">WRF MIA ↗</a></div>' +
    '<p class="uv-estado" role="status">Cargando corrida…</p><div class="uv-tiempo" hidden><label>Fecha del pronóstico (hora de Chile)' +
    '<select aria-label="Fecha del pronóstico de viento WRF"></select></label>' +
    '<div class="uv-botones"><button type="button" class="uv-anterior" aria-label="Fecha anterior">◀</button><button type="button" class="uv-play">Reproducir</button><button type="button" class="uv-siguiente" aria-label="Fecha siguiente">▶</button></div>' +
    '<input class="uv-slider" type="range" min="0" step="1" value="0" aria-label="Avance de la corrida WRF">' +
    '<div class="uv-escala ecmwf-escala" aria-label="Escala de viento de cero a sesenta y cuatro nudos o más"></div>' +
    '<div class="uv-marcas"><span>0 kt</span><span>16</span><span>32</span><span>48</span><span>64+ kt</span></div>' +
    '<label class="ww3-op"><input type="checkbox" checked> Flechas de dirección del viento</label>' +
    '<label class="ww3-op"><input type="checkbox" class="wrf-chk-b" checked> Bahías con su viento y pronóstico</label>' +
    '<p class="uv-ayuda">Viento medio a 10 m del modelo propio, solo en las zonas III a VI. Pulsa el mapa para ver rapidez, dirección y su evolución.</p>' +
    '<details><summary>Actualización y alcance</summary><p class="uv-info"></p><p>Modelo regional WRF 4.8.1 (ARW) corrido en un equipo propio, con condiciones iniciales y de borde del GFS 0,25° de NOAA. ' +
    'Dos dominios anidados: 3 km en la zona central (29,6° a 36,3° S) y 12 km en el resto; en cada punto se muestra el más fino disponible. ' +
    'Una corrida al día, cada 6 horas hasta +48 h. Es un modelo experimental en evaluación: no constituye aviso.</p></details></div>';
  contenedor.appendChild(panel);
  L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
  const estado = panel.querySelector('.uv-estado'), selector = panel.querySelector('select'), slider = panel.querySelector('.uv-slider'), play = panel.querySelector('.uv-play');
  const chkFlechas = panel.querySelector('.ww3-op input'), chkBahias = panel.querySelector('.wrf-chk-b');
  let ind = null, plazos = [], indice = 0, timer = null, overlay = null, token = 0, actual = null, mascara = null;
  const cache = new Map();
  const activo = () => map.hasLayer(grupo);
  const detener = () => { clearInterval(timer); timer = null; play.textContent = 'Reproducir'; play.setAttribute('aria-pressed', 'false'); };
  const anillos = g => g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  function dentro(lat, lon) {
    if (!mascara) return true;
    for (const f of mascara) for (const pol of anillos(f.geometry)) {
      let ok = false;
      pol.forEach((r, n) => {
        let c = false;
        for (let a = 0, b = r.length - 1; a < r.length; b = a++) { const [xa, ya] = r[a], [xb, yb] = r[b]; if ((ya > lat) !== (yb > lat) && lon < (xb - xa) * (lat - ya) / (yb - ya) + xa) c = !c; }
        if (n === 0) ok = c; else if (c) ok = false;
      });
      if (ok) return true;
    }
    return false;
  }
  // Rectángulo que encierra la máscara (o el dominio de 12 km si aún no hay máscara)
  function caja() {
    let s = 90, n = -90, w = 180, e = -180;
    if (mascara) for (const f of mascara) for (const pol of anillos(f.geometry)) for (const r of pol) for (const [lo, la] of r) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
    else { s = -44; n = -32; w = -80; e = -72; }
    return { s, n, w, e };
  }
  // Decodifica un PNG del índice en componentes u y v (nudos). fetch + createImageBitmap evita que el lienzo quede "contaminado".
  async function campo(c) {
    if (cache.has(c.archivo)) return cache.get(c.archivo);
    const pr = (async () => {
      const r = await fetch(WRF_BASE + c.archivo + '?c=' + ind.ciclo, { signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw Error('sin plazo');
      const bm = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const cv = document.createElement('canvas'); cv.width = c.nlon; cv.height = c.nlat;
      const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bm, 0, 0);
      const px = cx.getImageData(0, 0, c.nlon, c.nlat).data, n = c.nlat * c.nlon, u = new Float32Array(n), v = new Float32Array(n), K = 1.943844;
      for (let i = 0; i < n; i++) {
        const k = i * 4;
        if (px[k + 3] < 128) { u[i] = NaN; v[i] = NaN; continue; }
        u[i] = (px[k] / 127.5 - 1) * ind.escala_ms * K; v[i] = (px[k + 1] / 127.5 - 1) * ind.escala_ms * K;
      }
      return Object.assign({}, c, { u, v });
    })();
    cache.set(c.archivo, pr);
    try { return await pr; } catch (e) { cache.delete(c.archivo); throw e; }
  }
  // Interpolación bilineal en un dominio; NaN si cae fuera o sin dato
  function interp(d, lat, lon) {
    const fi = (lat - d.lat0) / d.dlat, fj = (lon - d.lon0) / d.dlon, i0 = Math.floor(fi), j0 = Math.floor(fj);
    if (i0 < 0 || j0 < 0 || i0 >= d.nlat - 1 || j0 >= d.nlon - 1) return null;
    const ti = fi - i0, tj = fj - j0; let su = 0, sv = 0, w = 0;
    for (const [di, dj, p] of [[0, 0, (1 - ti) * (1 - tj)], [0, 1, (1 - ti) * tj], [1, 0, ti * (1 - tj)], [1, 1, ti * tj]]) {
      const k = (i0 + di) * d.nlon + j0 + dj, a = d.u[k], b = d.v[k];
      if (!isNaN(a)) { su += a * p; sv += b * p; w += p; }
    }
    return w > 0.5 ? [su / w, sv / w] : null;
  }
  // Rapidez (kt), dirección de procedencia (°) y resolución en un punto, con el dominio más fino disponible
  function vientoEn(doms, lat, lon) {
    for (const d of doms) { const r = interp(d, lat, lon); if (r) { const [u, v] = r; return { vel: Math.hypot(u, v), dir: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360, res: d.resolucion }; } }
    return null;
  }
  const ordenar = arr => arr.slice().sort((a, b) => Math.abs(a.dlat) - Math.abs(b.dlat));   // fino primero
  function pintar() {
    const { s, n, w, e } = caja(), merc = la => Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360)), yN = merc(n), yS = merc(s);
    const W = Math.round((e - w) / 0.025), H = Math.round(W * (yN - yS) / ((e - w) * Math.PI / 180));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(W, H), px = img.data;
    for (let y = 0; y < H; y++) {
      const lat = Math.atan(Math.sinh(yN - (y + 0.5) / H * (yN - yS))) * 180 / Math.PI;
      for (let x = 0; x < W; x++) {
        const r = vientoEn(actual, lat, w + (x + 0.5) / W * (e - w)); if (!r) continue;
        const [R, G, B] = ecmwfRgb(r.vel), o = (y * W + x) * 4; px[o] = R; px[o + 1] = G; px[o + 2] = B; px[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    if (mascara) {
      const X = lo => (lo - w) / (e - w) * W, Y = la => (yN - merc(la)) / (yN - yS) * H;
      ctx.globalCompositeOperation = 'destination-in'; ctx.beginPath();
      for (const f of mascara) for (const pol of anillos(f.geometry)) for (const r of pol) r.forEach(([lo, la], k) => k ? ctx.lineTo(X(lo), Y(la)) : ctx.moveTo(X(lo), Y(la)));
      ctx.fill('evenodd'); ctx.globalCompositeOperation = 'source-over';
    }
    if (overlay) grupo.removeLayer(overlay);
    overlay = L.imageOverlay(cv.toDataURL('image/png'), [[s, w], [n, e]], { pane: 'wrfPane', opacity: 0.72, interactive: true, bubblingMouseEvents: false,
      attribution: 'Viento: WRF propio (MeteoIA)' }).on('click', consultar).addTo(grupo);
    pintarFlechas(); pintarBahias();
  }
  // Bahías dentro de las zonas III a VI (con medio grado de tolerancia: el punto del modelo puede quedar en la orilla)
  const enZonas = (la, lo) => [0, -0.1, 0.1].some(dl => [0, 0.25, -0.25, 0.5, -0.5].some(d => dentro(la + dl, lo + d)));   // Valparaíso queda justo en el límite norte de la zona III
  async function cargarBahias() {
    if (bahias) return bahias;
    try {
      const r = await fetch(WRF_BASE.replace(/viento_mia\/$/, '') + 'wrf_propio.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      const d = await r.json();
      bahias = (d.bahias || []).filter(b => b.punto && isFinite(b.punto.lat) && !b.error);
    } catch (e) { bahias = []; }
    try {
      const a = await fetch(WRF_BASE.replace(/viento_mia\/$/, '') + 'wrf_ia_ajuste.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(30000) }).then(r => r.json());
      rachasCal = {}; for (const x of Object.values(a.bahias || {})) if (x.nombre && x.rachas) rachasCal[x.nombre] = Object.assign({ n: x.n }, x.rachas);
      rachasCal._verif = a.verificacion || null;
    } catch (e) { rachasCal = {}; }
    return bahias;
  }
  // Prioridad de etiquetas cuando no caben todas: primero las bahías principales
  const PRIORIDAD = ['Valparaíso', 'Talcahuano', 'San Antonio', 'Puerto Montt', 'Constitución', 'Corral', 'Lebu', 'Isla Mocha', 'Ancud', 'Quellón',
    'Coronel', 'San Vicente', 'Lota', 'Lirquén', 'Puerto Saavedra', 'Isla Guafo', 'Golfo de Penas'];
  const rango = n => { const k = PRIORIDAD.indexOf(n); return k < 0 ? 99 : k; };
  function pintarBahias() {
    bahiasG.clearLayers();
    if (!bahias || !actual || !activo() || !chkBahias.checked) return;
    const ocupadas = [];                                // cajas de etiquetas ya puestas (píxeles del mapa)
    const choca = r => ocupadas.some(o => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h);
    for (const b of bahias.slice().sort((x, y) => rango(x.nombre) - rango(y.nombre))) {
      const { lat, lon } = b.punto; if (mascara && !enZonas(lat, lon)) continue;
      const r = vientoEn(actual, lat, lon);
      const col = r ? `rgb(${ecmwfRgb(r.vel).join(',')})` : '#ffffff';
      const ra = r ? rachaDe(b.nombre, r.vel) : null;
      const txt = r ? `${Math.round(r.vel)} kt ${ww3Rumbo(r.dir)}${ra ? ` · R ${ra}` : ''}` : 's/d';
      const pt = map.latLngToContainerPoint([lat, lon]), caja = { x: pt.x + 16, y: pt.y - 9, w: (b.nombre.length + txt.length + 1) * 6.6, h: 16 };
      const conNombre = !choca(caja) && !choca({ x: pt.x - 7, y: pt.y - 7, w: 14, h: 14 });
      if (conNombre) ocupadas.push(caja);
      ocupadas.push({ x: pt.x - 7, y: pt.y - 7, w: 14, h: 14 });
      L.marker([lat, lon], { pane: 'wrfBahiaPane', title: `${b.nombre}: ${txt.replace(' · R ', ', rachas ')}${ra ? ' kt' : ''}`, icon: L.divIcon({ className: 'wrf-bahia', iconSize: [14, 14], iconAnchor: [7, 7],
        html: `<i style="background:${col}"></i>${conNombre ? `<b>${escapar(b.nombre)} <span>${escapar(txt)}</span></b>` : ''}` }) })
        .bindTooltip(`${escapar(b.nombre)} · ${escapar(txt.replace(' · R ', ', rachas '))}${ra ? ' kt' : ''}`, { direction: 'right', offset: [8, 0] })
        .on('click', () => fichaBahia(b)).addTo(bahiasG);
    }
  }
  function fichaBahia(b) {
    const P = b.pronostico || {}, dias = P.dias || [];
    const r = actual && vientoEn(actual, b.punto.lat, b.punto.lon), p = plazos[indice];
    const fdia = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
    const cal = rachasCal[b.nombre], ra = r ? rachaDe(b.nombre, r.vel) : null;
    const filas = dias.map(d => { const rd = isFinite(d.viento_max_kt) ? rachaDe(b.nombre, d.viento_max_kt) : null; return `<tr><th>${escapar(fdia(d.fecha))}</th><td><b>Viento:</b> ${escapar(d.viento || '–')}` +
      `${rd ? `<br><b>Rachas estimadas:</b> hasta ${rd} kt` : ''}` +
      `${d.nubosidad ? `<br><b>Cielo:</b> ${escapar(d.nubosidad)}${d.nubosidad_detalle ? ', ' + escapar(d.nubosidad_detalle) : ''}` : ''}` +
      `${d.precipitacion ? `<br><b>Lluvia:</b> ${escapar(d.precipitacion)}` : ''}` +
      `${isFinite(d.temp_min) && isFinite(d.temp_max) ? `<br><b>T°:</b> ${d.temp_min} a ${d.temp_max} °C` : ''}</td></tr>`; }).join('');
    const notaR = cal && cal.exceso_kt && cal.desde_kt != null
      ? `Rachas estimadas: sostenido + ${cal.exceso_kt} kt cuando el sostenido llega a ${cal.desde_kt} kt, aprendido de ${cal.n} días del boletín profesional (MeteoIA).`
      : cal ? `Sin estimación de rachas: el boletín profesional las pone en ${Math.round((cal.frecuencia || 0) * 100)} % de los días en esta bahía.` : 'Sin calibración de rachas para esta bahía.';
    L.popup({ className: 'uv-popup', maxWidth: 360, autoPanPaddingTopLeft: [10, 10] }).setLatLng([b.punto.lat, b.punto.lon]).setContent(
      `<div class="uv-ficha wrf-ficha-b"><b>${escapar(b.nombre)}</b> · WRF propio ${escapar(b.resolucion || '')}` +
      (r ? `<p>${escapar(ww3Fecha(p.valido))}<br><strong>${Math.round(r.vel)} kt</strong> ${ww3Rumbo(r.dir)} (${Math.round(r.dir)}°) · Beaufort ${ecmwfBeaufort(r.vel)}${ra ? `<br>Rachas estimadas: <b>${ra} kt</b>` : ''}</p>` : '') +
      (P.situacion_sinoptica ? `<p class="wrf-sit">${escapar(P.situacion_sinoptica)}</p>` : '') +
      (filas ? `<table class="wrf-tabla">${filas}</table>` : '<p>Sin pronóstico escrito para esta bahía.</p>') +
      `<p class="wrf-sit">${escapar(notaR)}</p><small>Redacción automática desde la salida del modelo (corrida ${escapar(P.inicializacion_utc || '')} UTC). <a href="https://meteoia.cl/ia.html" target="_blank" rel="noopener">Ver en MeteoIA ↗</a></small></div>`).openOn(map);
  }
  function pintarFlechas() {
    flechas.clearLayers();
    if (!actual || !activo() || !chkFlechas.checked) return;
    const b = map.getBounds().pad(0.05), { s, n, w, e } = caja();
    const paso = 40 / (256 * Math.pow(2, map.getZoom()) / 360);           // ~40 px entre flechas, en grados
    for (let lat = Math.max(s, b.getSouth()); lat <= Math.min(n, b.getNorth()); lat += paso)
      for (let lon = Math.max(w, b.getWest()); lon <= Math.min(e, b.getEast()); lon += paso) {
        if (!dentro(lat, lon)) continue;
        const r = vientoEn(actual, lat, lon); if (!r || r.vel < 1) continue;
        const largo = 10 + Math.min(r.vel, 50) * 0.3;
        L.marker([lat, lon], { pane: 'wrfFlechaPane', interactive: false, keyboard: false, icon: L.divIcon({ className: 'ww3-flecha ecmwf-flecha', iconSize: [0, 0],
          html: `<svg width="30" height="30" viewBox="-15 -15 30 30" style="transform:rotate(${(r.dir + 180) % 360}deg)"><path d="M0 ${largo / 2}V${-largo / 2}M-4 ${-largo / 2 + 5}L0 ${-largo / 2}L4 ${-largo / 2 + 5}" /></svg>` }) }).addTo(flechas);
      }
  }
  function consultar(ev) {
    const { lat, lng } = ev.latlng;
    if (!dentro(lat, lng)) return;
    const r = vientoEn(actual, lat, lng); if (!r) return;
    const p = plazos[indice];
    const nivel = r.vel > 34 ? ' · <b style="color:#c4162f">sobre 34 kt</b>' : r.vel > 25 ? ' · <b style="color:#b07d00">sobre 25 kt</b>' : '';
    const ficha = evol => `<div class="uv-ficha"><b>Viento WRF propio</b> · ${escapar(ww3Fecha(p.valido))}<p>Viento medio a 10 m<br><strong>${Math.round(r.vel)} kt</strong> ${ww3Rumbo(r.dir)} (${Math.round(r.dir)}°)</p>` +
      `<p>Beaufort ${ecmwfBeaufort(r.vel)}${nivel}</p><div class="ec-evol"><b>Próximas 48 h</b>${evol}</div>` +
      `<small>${Math.abs(lat).toFixed(2)}° S · ${Math.abs(lng).toFixed(2)}° W · malla de ${escapar(r.res)}. Dirección de procedencia.</small></div>`;
    const pop = L.popup({ className: 'uv-popup', maxWidth: 330, autoPanPaddingTopLeft: [10, 10] }).setLatLng(ev.latlng).setContent(ficha('<p class="ec-carga">Cargando la evolución…</p>')).openOn(map);
    const ciclo = ind.ciclo;
    Promise.all(plazos.map(async q => ({ t: Date.parse(q.valido), r: vientoEn(ordenar(await Promise.all(q.campos.map(campo))), lat, lng) })))
      .then(S => { if (map.hasLayer(pop) && ind.ciclo === ciclo) pop.setContent(ficha(grafico(S, Date.parse(p.valido)))); })
      .catch(() => { const c = pop.getElement() && pop.getElement().querySelector('.ec-carga'); if (c) c.textContent = 'No se pudo cargar la evolución del viento.'; });
  }
  function grafico(S, tSel) {
    S = S.filter(s => s.r);
    if (S.length < 2) return '<p>Sin datos suficientes en este punto.</p>';
    const W = 300, H = 140, iz = 28, de = 6, ar = 18, ab = 20, w = W - iz - de, h = H - ar - ab;
    const t0 = S[0].t, t1 = S[S.length - 1].t, ymax = Math.max(35, Math.ceil(Math.max(...S.map(s => s.r.vel)) / 10) * 10);
    const X = t => iz + (t - t0) / (t1 - t0) * w, Y = v => ar + h - v / ymax * h;
    let g = '';
    for (let v = 0; v <= ymax; v += 10) g += `<line x1="${iz}" x2="${W - de}" y1="${Y(v)}" y2="${Y(v)}" stroke="#2c4560" stroke-width=".6"/><text x="${iz - 3}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
    for (const [v, c] of [[25, '#b07d00'], [34, '#c4162f']]) if (v <= ymax) g += `<line x1="${iz}" x2="${W - de}" y1="${Y(v)}" y2="${Y(v)}" stroke="${c}" stroke-width=".8" stroke-dasharray="3 3"/>`;
    const dia = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
    let d = dia(t0);
    for (let t = t0; t <= t1; t += 3600e3) { const dd = dia(t); if (dd !== d) { d = dd; g += `<line x1="${X(t)}" x2="${X(t)}" y1="${ar}" y2="${ar + h}" stroke="#5d7a96" stroke-width=".7"/><text x="${X(t) + 2}" y="${H - 6}">${new Date(t).toLocaleDateString('es-CL', { timeZone: 'America/Santiago', weekday: 'short', day: 'numeric' }).replace('.', '')}</text>`; } }
    S.forEach(s => { g += `<g transform="translate(${X(s.t)},9) rotate(${(s.r.dir + 180) % 360})"><path d="M0 5V-5M-3 -1L0 -5L3 -1" fill="none" stroke="#c9d9ea" stroke-width="1.3" stroke-linecap="round"/></g>`; });
    if (tSel >= t0 && tSel <= t1) g += `<line x1="${X(tSel)}" x2="${X(tSel)}" y1="${ar}" y2="${ar + h}" stroke="#2f8cff" stroke-width="1.2"/>`;
    const linea = S.map((s, n) => `${n ? 'L' : 'M'}${X(s.t).toFixed(1)},${Y(s.r.vel).toFixed(1)}`).join('');
    return `<svg class="ec-graf" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Evolución del viento WRF en el punto">${g}<path d="${linea}" fill="none" stroke="#4fb3ff" stroke-width="2"/>` +
      S.map(s => `<circle cx="${X(s.t).toFixed(1)}" cy="${Y(s.r.vel).toFixed(1)}" r="2.2" fill="#4fb3ff"/>`).join('') + '</svg>' +
      '<div class="ec-ley"><span><i style="background:#4fb3ff"></i>Viento medio</span><span><i style="background:#b07d00"></i>25 kt</span><span><i style="background:#c4162f"></i>34 kt</span> · nudos, hora de Chile</div>';
  }
  async function mostrar(k) {
    if (!plazos.length || !activo()) return;
    const solicitud = ++token; indice = (k + plazos.length) % plazos.length;
    const p = plazos[indice]; selector.value = String(indice); slider.value = String(indice);
    estado.textContent = ww3Fecha(p.valido) + ' · +' + p.paso + ' h';
    try {
      const doms = ordenar(await Promise.all(p.campos.map(campo)));
      if (solicitud !== token || !activo()) return;
      actual = doms; pintar(); map.closePopup();
    } catch (e) { if (solicitud === token) { detener(); estado.textContent = 'No se pudo mostrar esta fecha del viento WRF.'; } }
  }
  async function cargar() {
    try {
      const r = await fetch(WRF_BASE + 'indice.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw Error('sin corrida');
      const nuevo = await r.json();
      if (!nuevo.campos?.length) throw Error('sin campos');
      if (ind && nuevo.ciclo === ind.ciclo && nuevo.generado === ind.generado) return;
      ind = nuevo; cache.clear(); bahias = null; cargarBahias().then(pintarBahias);
      const c0 = Date.UTC(+ind.ciclo.slice(0, 4), +ind.ciclo.slice(4, 6) - 1, +ind.ciclo.slice(6, 8), +ind.ciclo.slice(8, 10));
      const porT = new Map();
      for (const c of ind.campos) { if (!porT.has(c.valido)) porT.set(c.valido, []); porT.get(c.valido).push(c); }
      plazos = [...porT.entries()].sort((a, b) => Date.parse(a[0]) - Date.parse(b[0])).map(([valido, campos]) => ({ valido, campos, paso: Math.round((Date.parse(valido) - c0) / 3600e3) }));
      selector.innerHTML = plazos.map((p, k) => `<option value="${k}">${escapar(ww3Fecha(p.valido))} · +${p.paso} h</option>`).join('');
      slider.max = String(plazos.length - 1);
      panel.querySelector('.uv-tiempo').hidden = false;
      panel.querySelector('.uv-info').textContent = `Corrida ${ww3Fecha(new Date(c0).toISOString())} (hora de Chile), ${plazos.length} fechas cada 6 horas hasta +${plazos.at(-1).paso} h. Publicada ${ww3Fecha(ind.generado)}.`;
      const ahora = Date.now(); let k = 0;
      plazos.forEach((p, n) => { if (Math.abs(Date.parse(p.valido) - ahora) < Math.abs(Date.parse(plazos[k].valido) - ahora)) k = n; });
      await mostrar(k);
    } catch (e) { if (!ind) estado.textContent = 'El viento WRF aún no está disponible. Se publica con la próxima corrida del modelo propio.'; }
  }
  selector.onchange = () => { detener(); mostrar(+selector.value); };
  slider.oninput = () => { detener(); mostrar(+slider.value); };
  panel.querySelector('.uv-anterior').onclick = () => { detener(); mostrar(indice - 1); };
  panel.querySelector('.uv-siguiente').onclick = () => { detener(); mostrar(indice + 1); };
  play.onclick = () => { if (timer) return detener(); play.textContent = 'Pausa'; play.setAttribute('aria-pressed', 'true'); timer = setInterval(() => mostrar(indice + 1), 1200); };
  chkFlechas.onchange = pintarFlechas;
  chkBahias.onchange = pintarBahias;
  map.on('moveend zoomend', () => { if (activo()) { pintarFlechas(); pintarBahias(); } });
  grupo.on('add', () => { panel.hidden = false; flechas.addTo(map); bahiasG.addTo(map); cargarBahias().then(pintarBahias); cargar(); });
  grupo.on('remove', () => { panel.hidden = true; detener(); map.removeLayer(flechas); map.removeLayer(bahiasG); map.closePopup(); });
  setInterval(() => { if (activo()) cargar(); }, 30 * 60000);
  grupo.ponerMascara = fs => { mascara = fs; if (activo() && actual) pintar(); };
  return grupo;
}
