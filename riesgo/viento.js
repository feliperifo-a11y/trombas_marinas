// ============================ Alerta preventiva de viento a 10 días (plataforma MeteoIA Pro, copia de meteoia.cl) ============================
// Lee api/viento, que viene de meteoia.cl/data/viento_alerta.json (scripts/viento_alerta.py): parámetros de aviso por viento del PD OPE-07 aplicados al viento
// a 10 m del ECMWF IFS 0,1° de 0 a 240 h (desde el sexto día, solo tendencia), por área de responsabilidad de cada CMM, Juan Fernández e Isla de Pascua.
// Estimación automática: no constituye aviso.
function crearAlertaViento(L, map, h) {
  const escH = h.escH;
  const CAT = {
    E: { txt: 'Aviso especial', corto: 'E', cls: 'v1', color: '#2196f3' },
    M: { txt: 'Mal tiempo', corto: 'MT', cls: 'v2', color: '#ffc414' },
    VF: { txt: 'Viento fuerte', corto: 'VF', cls: 'v3', color: '#e02945' },
    T: { txt: 'Temporal', corto: 'T', cls: 'v4', color: '#8a3fe0' }
  };
  const NADA = { txt: 'Sin aviso estimado', corto: '', cls: 'v0' };
  const ROSA = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const rosa = d => d == null ? '–' : ROSA[Math.round(d / 22.5) % 16];
  const beaufort = kt => [1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64].findIndex(l => kt < l) < 0 ? 12 : [1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64].findIndex(l => kt < l);
  const dm = (v, pos, neg) => { const t = Math.round(Math.abs(v) * 60), g = Math.floor(t / 60), mi = t - g * 60; return `${g}°${String(mi).padStart(2, '0')}′ ${v < 0 ? neg : pos}`; };
  const fechaCorta = f => { const d = new Date(f + 'T12:00:00Z'), o = t => d.toLocaleDateString('es-CL', { ...t, timeZone: 'UTC' }).replace('.', '').slice(0, 3); return `${o({ weekday: 'short' })}<br><b>${d.getUTCDate()} ${o({ month: 'short' })}</b>`; };
  const corridaTxt = c => { const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d)/.exec(c); return m ? `${+m[3]} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][m[2] - 1]} ${m[1]}, ${m[4]} UTC` : c; };
  const nombreCorto = z => z.id === 'RN' ? 'Rapa Nui' : z.nombre.split(' · ')[0].replace(/^(CMM|Archipiélago) /, '');
  const fechaLarga = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const horaChile = iso => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
  const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });

  const card = document.createElement('section');
  card.className = 'card mar-card vto-card'; card.id = 'alertaViento'; card.hidden = true;
  card.innerHTML = `<div class="vto-cab"><svg class="vto-ico" viewBox="0 0 48 40" aria-hidden="true"><path d="M3 14h26a6 6 0 1 0-6-6M3 21h36a6 6 0 1 0-6-6M3 28h22a5.500 5.500 0 1 1-5.500 5.500"/></svg>
      <div class="vto-tit"><h2>Viento · perspectiva a 10 días</h2><p class="mar-sub" aria-live="polite">Cargando…</p></div><span class="vto-etq">Estimación automática · no constituye aviso</span>
      <span class="vto-bot"><button type="button" class="mar-min" aria-label="Minimizar panel" title="Minimizar / ampliar">▾</button><button type="button" class="mar-cerrar" aria-label="Cerrar panel" title="Cerrar">✕</button></span></div>
    <div class="mar-tabla-wrap"></div>
    <div class="vto-ley">${Object.values(CAT).map(c => `<span><i class="${c.cls}"></i>${c.txt}</span>`).join('')}<span><i class="mav"></i>Aviso oficial vigente</span><span class="vto-un">Rango de viento: kt</span>
      <details class="mar-crit"><summary>Criterios y fuentes</summary><div></div></details></div>`;
  // La tabla va sobre el mapa, a todo el ancho; la ficha del día elegido flota en el mapa (en el celular, bajo la tabla)
  const raiz = document.documentElement, wrap = document.getElementById('mapWrap');
  wrap.parentNode.insertBefore(card, wrap);
  const det = document.createElement('div'); det.className = 'vto-det'; det.setAttribute('aria-live', 'polite'); det.hidden = true;
  const AYUDA = '<p class="vto-ayuda"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.500"/><path d="M12 11v6M12 7.200v.1"/></svg>Selecciona una celda para explorar el viento y el área evaluada.</p>';
  det.innerHTML = AYUDA;
  const angosto = matchMedia('(max-width:760px)');
  const ubicar = () => angosto.matches ? card.appendChild(det) : wrap.appendChild(det);
  ubicar(); angosto.addEventListener('change', ubicar);
  L.DomEvent.disableClickPropagation(det); L.DomEvent.disableScrollPropagation(det);
  const Centrar = L.Control.extend({ options: { position: 'topleft' }, onAdd() {
    const b = L.DomUtil.create('button', 'vto-centrar'); b.type = 'button'; b.title = 'Ver todo Chile'; b.setAttribute('aria-label', 'Ver todo Chile');
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.500"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>';
    L.DomEvent.disableClickPropagation(b); b.onclick = () => chile(); return b; } });
  const centrar = new Centrar(), chile = () => map.fitBounds([[-56.5, -82], [-17.5, -66]]);
    const sub = card.querySelector('.mar-sub'), tablaWrap = card.querySelector('.mar-tabla-wrap'), crit = card.querySelector('.mar-crit div');
  const grupo = L.layerGroup();
  let datos = null, sel = null, cargado = 0, isoMia = false;
  // Isobaras del momento como contexto: solo acompañan al día de hoy, para no mezclarlas con el viento de otro día
  const isobaras = v => { if (!h.isobaras) return; if (v) { if (h.isobaras(true)) isoMia = true; } else if (isoMia) { h.isobaras(false); isoMia = false; } };

  card.querySelector('.mar-cerrar').onclick = () => cerrar();
  card.querySelector('.mar-min').onclick = () => { card.classList.toggle('mar-minimizada'); map.invalidateSize({ animate: false }); };
  function cerrar() {
    card.hidden = true; det.hidden = true; raiz.classList.remove('vtoVista'); map.removeLayer(grupo); map.removeControl(centrar); isobaras(false);
    map.invalidateSize({ animate: false });
  }
  function soltar() {
    sel = null; grupo.clearLayers(); det.innerHTML = AYUDA; det.classList.remove('vto-ficha');
    tablaWrap.querySelectorAll('.mar-c.sel').forEach(b => { b.classList.remove('sel'); b.setAttribute('aria-pressed', 'false'); }); isobaras(true); chile();
  }

  async function cargar() {
    const primera = !datos;
    try {
      const r = await fetch('api/viento', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      datos = await r.json(); cargado = Date.now();
    } catch (e) {
      datos = null;
      sub.textContent = 'Aún no hay una corrida procesada o no se pudo leer el archivo. Se genera con cada corrida nueva del ECMWF (00 y 12 UTC).';
      tablaWrap.innerHTML = ''; return void map.invalidateSize({ animate: false });
    }
    pintar(); map.invalidateSize({ animate: false });
    if (primera) map.fitBounds([[-56.5, -82], [-17.5, -66]], { animate: false });
  }

  function pintar() {
    const d = datos, h0 = hoy();
    const fechas = d.fechas.filter(f => f >= h0);
    const viejo = Date.now() - new Date(d.generado) > 20 * 3600e3;
    sub.innerHTML = `${escH(d.fuente.split(', ').slice(0, 2).join(' · '))} · corrida ${escH(corridaTxt(d.corrida))} · <span class="vto-proc">procesada ${escH(horaChile(d.generado))} (hora Chile)</span>`
      + (viejo ? ' <b class="mar-viejo">Datos con más de 20 h: la corrida no se ha actualizado.</b>' : '');
    const dia = f => Math.round((new Date(f + 'T12:00:00Z') - new Date(h0 + 'T12:00:00Z')) / 864e5);
    const grupoDe = f => dia(f) < 1 ? 0 : dia(f) < 3 ? 1 : dia(f) < 6 ? 2 : 3;
    const tramos = [];
    fechas.forEach(f => { const g = grupoDe(f); if (!tramos.length || tramos[tramos.length - 1].g !== g) tramos.push({ g, n: 1 }); else tramos[tramos.length - 1].n++; });
    const nombresG = ['< 24 h', 'Alerta preventiva', 'Perspectiva', 'Tendencia'];
    let html = `<table class="vto-tabla"><thead><tr class="vto-gr"><td></td>${tramos.map(t => `<th scope="colgroup" colspan="${t.n}" class="vto-g${t.g}">${nombresG[t.g]}</th>`).join('')}</tr>`
      + `<tr class="vto-dias"><th scope="col" class="vto-z">Área</th>${fechas.map(f => `<th scope="col" class="vto-g${grupoDe(f)}" title="${escH(fechaLarga(f))}">${fechaCorta(f)}</th>`).join('')}</tr></thead><tbody>`;
    d.zonas.forEach((z, zi) => {
      html += `<tr><th scope="row" class="vto-z" title="${escH(z.nombre)}"><b>${escH(z.id)}</b><span>${escH(nombreCorto(z))}</span></th>`;
      fechas.forEach(f => {
        const i = z.celdas.findIndex(c => c.fecha === f), c = z.celdas[i];
        if (!c) { html += `<td class="vto-g${grupoDe(f)}"><span class="mar-c vto-sd" title="Sin datos">–</span></td>`; return; }
        const k = CAT[c.cat] || NADA, p = c.persistencia || [0, 0], esSel = sel && sel[0] === zi && sel[1] === i;
        const rg = c.rango ? `${c.dir_dom != null ? rosa(c.dir_dom) + ' ' : ''}${c.rango[0]}/${c.rango[1]} kt` : '';
        const tit = `${z.nombre} · ${fechaLarga(f)}: ${k.txt}${c.cat ? ` (${c.vel} kt del ${rosa(c.dir)})` : ''}${rg ? ` · viento ${rg}` : ''}${c.cat && p[1] > 1 ? ` · ${p[0]} de ${p[1]} corridas` : ''}${c.aviso ? ' · aviso oficial vigente' : ''}`;
        html += `<td class="vto-g${grupoDe(f)}"><button type="button" aria-pressed="${!!esSel}" class="mar-c ${k.cls}${c.aviso ? ' mav' : ''}${esSel ? ' sel' : ''}" data-z="${zi}" data-i="${i}" title="${escH(tit)}" aria-label="${escH(tit)}">`
          + `${k.corto ? `<b>${k.corto}</b>` : ''}${c.rango ? `<span>${c.rango[0]}/${c.rango[1]}</span>` : ''}</button></td>`;
      });
      html += '</tr>';
    });
    tablaWrap.innerHTML = html + '</tbody></table>';
    tablaWrap.querySelectorAll('button.mar-c').forEach(b => b.onclick = () => elegir(+b.dataset.z, +b.dataset.i));
    const cr = d.criterios || {};
    crit.innerHTML = `<p><b>Parámetros por área:</b></p><ul>${(cr.areas || []).map(x => `<li>${escH(x)}</li>`).join('')}</ul>`
      + `<p><b>Notas:</b></p><ul>${(cr.notas || []).map(x => `<li>${escH(x)}</li>`).join('')}</ul>`
      + `<p>Cada área va desde la costa hasta su límite oceánico, sin aguas interiores.</p><p>La confianza se indica como el número de corridas recientes (hasta 3) que muestran un aviso ese día. Fuente de los parámetros: ${escH(cr.fuente || '')}. Modelo: ${escH(d.fuente)}; Isla de Pascua: ECMWF IFS 0,25° vía Open-Meteo.</p>`;
    if (sel) elegir(sel[0], sel[1], true);
  }

  function elegir(zi, i, sinZoom) {
    sel = [zi, i];
    tablaWrap.querySelectorAll('.mar-c.sel').forEach(b => { b.classList.remove('sel'); b.setAttribute('aria-pressed', 'false'); });
    const btn = tablaWrap.querySelector(`.mar-c[data-z="${zi}"][data-i="${i}"]`); if (btn) { btn.classList.add('sel'); btn.setAttribute('aria-pressed', 'true'); }
    const z = datos.zonas[zi], c = z.celdas[i], k = CAT[c.cat] || NADA, p = c.persistencia || [0, 0];
    let t = `<button type="button" class="vto-soltar" aria-label="Quitar selección" title="Quitar selección">✕</button><h3>${escH(z.nombre)} · ${escH(fechaLarga(c.fecha))}</h3><p class="mar-cat ${k.cls}">${escH(k.txt)}</p>`;
    if (c.cat) {
      t += `<dl>${c.rango ? `<dt>Viento en el área</dt><dd>${c.dir_dom != null ? escH(rosa(c.dir_dom)) + ' ' : ''}${c.rango[0]}/${c.rango[1]} kt</dd>` : ''}<dt>Viento máximo</dt><dd>${c.vel} kt del ${escH(rosa(c.dir))} (${c.dir}°) · Beaufort ${beaufort(c.vel)}</dd>`
        + `<dt>Ráfaga en ese punto</dt><dd>${c.raf == null ? '–' : c.raf + ' kt'}</dd>`
        + `<dt>Extensión</dt><dd>${c.frac} % de los puntos del área · sector ${escH(c.sector)}</dd>`
        + `<dt>Punto del máximo</dt><dd>${dm(c.lat, 'N', 'S')} · ${dm(c.lon, 'E', 'W')}</dd>`
        + `<dt>Hora del máximo</dt><dd>${escH(horaChile(c.valido))} (hora Chile)</dd>`
        + `<dt>Persistencia</dt><dd>${p[1] ? `${p[0]} de ${p[1]} corridas recientes` : 'primera corrida'}</dd></dl>`;
    } else if (c.vmax != null) {
      t += `<p>${c.rango ? `Viento en el área: ${c.dir_dom != null ? escH(rosa(c.dir_dom)) + ' ' : ''}${c.rango[0]}/${c.rango[1]} kt. ` : ''}Máximo puntual: ${c.vmax} kt, bajo los parámetros de aviso (o sin la extensión y duración requeridas).</p>`;
    }
    if (c.aviso) t += `<p class="mar-nota mar-nota-av">Aviso oficial de viento vigente: ${escH(c.aviso)}.</p>`;
    const n = Math.round((new Date(c.fecha + 'T12:00:00Z') - new Date(hoy() + 'T12:00:00Z')) / 864e5);
    t += `<p class="mar-nota">${n < 1 ? 'Plazo menor que las 24 h de antelación que exige el PD OPE-07 para emitir el aviso.' : n < 3 ? 'Alerta preventiva: plazo de 1 a 2 días.' : n < 6 ? 'Perspectiva: plazo de 3 a 5 días; la confianza disminuye con el plazo.' : 'Tendencia: plazo de 6 a 10 días. Indica solo la posibilidad de un evento; confírmelo con las corridas siguientes.'}</p>`;
    if (z.fuente) t += `<p class="mar-nota">Fuente para esta área: ${escH(z.fuente)}.</p>`;
    det.innerHTML = t; det.classList.add('vto-ficha'); det.scrollTop = 0; det.querySelector('.vto-soltar').onclick = soltar;
    isobaras(c.fecha === hoy());
    grupo.clearLayers();
    z.puntos.forEach(pt => L.circleMarker(pt, { radius: 2.5, weight: 1, color: '#1f6fb2', fillColor: '#5fb0ff', fillOpacity: .6, interactive: false }).addTo(grupo));
    if (c.cat && c.lat != null) L.circleMarker([c.lat, c.lon], { radius: 9, weight: 3, color: '#fff', fillColor: k.color, fillOpacity: 1 }).bindTooltip(`${k.txt}: ${c.vel} kt del ${rosa(c.dir)}`, { direction: 'top' }).addTo(grupo);
    if (!map.hasLayer(grupo)) grupo.addTo(map);
    if (!sinZoom && z.puntos.length) map.fitBounds(L.latLngBounds(z.puntos).pad(0.15), { maxZoom: 8, paddingTopLeft: angosto.matches ? [0, 0] : [Math.min(270, wrap.clientWidth * .25), 0], paddingBottomRight: angosto.matches ? [0, 0] : [Math.min(470, wrap.clientWidth * .45), 0] });
  }

  return {
    abrir() {
      if (!card.hidden) return;
      card.hidden = false; det.hidden = false; card.classList.remove('mar-minimizada'); raiz.classList.add('vtoVista'); centrar.addTo(map);
      map.invalidateSize({ animate: false }); window.scrollTo(0, 0);
      if (sel) { sel = null; grupo.clearLayers(); det.innerHTML = AYUDA; det.classList.remove('vto-ficha'); if (datos) pintar(); }
      isobaras(true); map.fitBounds([[-56.5, -82], [-17.5, -66]], { animate: false });
      if (!datos || Date.now() - cargado > 10 * 60e3) cargar();
    },
    cerrar,
    recargar: cargar,
    get abierto() { return !card.hidden; }
  };
}
