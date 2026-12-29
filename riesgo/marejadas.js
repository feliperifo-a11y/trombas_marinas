// ============================ Alerta preventiva de marejadas a 10 días (plataforma MeteoIA, copia de meteoia.cl) ============================
// Lee data/marejadas_alerta.json (scripts/marejadas_alerta.py): criterios de la O.P.I. N° 1107 aplicados al pronóstico
// GFS-Wave (WAVEWATCH III) de 0 a 240 h, por zona costera del Cuadro "F" (zona contigua) y en Juan Fernández y Rapa Nui.
// Estimación automática: no constituye aviso.
function crearAlertaMarejadas(L, map, h) {
  const escH = h.escH;
  const CAT = [
    { txt: 'Sin marejadas', corto: '', cls: 'm0' },
    { txt: 'Marejadas', corto: 'M', cls: 'm1', color: '#f5b83d' },
    { txt: 'Marejadas anormales', corto: 'MA', cls: 'm2', color: '#c62828' }
  ];
  const ROSA = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const rosa = d => d == null ? '–' : ROSA[Math.round(d / 22.5) % 16];
  // Escala Armada de oleaje
  const escala = hs => hs == null ? '' : hs < 0.5 ? 'rizada' : hs < 1.25 ? 'marejadilla' : hs < 2.5 ? 'marejada' : hs < 4 ? 'gruesa' : hs <= 6 ? 'muy gruesa' : 'sobre 6 m';
  const num = (v, d = 1) => v == null ? '–' : Number(v).toFixed(d).replace('.', ',');
  const m05 = v => Number.isInteger(+v) ? String(v) : String(v).replace('.', ',');   // 2 · 2,5
  const rangoTxt = c => c.rango ? `${m05(c.rango[0])}–${m05(c.rango[1])}` : '';
  const dm = (v, pos, neg) => {
    const t = Math.round(Math.abs(v) * 60), g = Math.floor(t / 60), mi = t - g * 60;
    return `${g}°${String(mi).padStart(2, '0')}′ ${v < 0 ? neg : pos}`;
  };
  const utc = (f, o) => new Date(f + 'T12:00:00Z').toLocaleDateString('es-CL', { ...o, timeZone: 'UTC' }).replace(/\./g, '');
  const diaMes = f => `${+f.slice(8, 10)} ${utc(f, { month: 'short' }).slice(0, 3)}`;   // 24 dic
  const diaSem = f => utc(f, { weekday: 'short' }).slice(0, 3);                          // jue
  const nombreCorto = n => n.replace(/^Archipiélago /, '');
  const OLA = '<svg class="mar-ola" viewBox="0 0 48 32" aria-hidden="true" fill="none" stroke-linecap="round" stroke-width="3"><path d="M3 22C11 22 12 5 26 5c8 0 13 5 13 10 0 4-3 6-6 6s-5-2-5-4 2-3 3-3"/><path d="M12 22c4 0 5-9 12-10"/><path d="M3 28c5 0 5-2 9-2s5 2 9 2 5-2 9-2 5 2 9 2 4-1 6-1"/></svg>';
  const fechaLarga = f => new Date(f + 'T12:00:00Z').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const horaChile = iso => new Date(iso).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
  const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });

  const card = document.createElement('section');
  card.className = 'card mar-card'; card.id = 'alertaMar'; card.hidden = true;
  card.innerHTML = `<div class="mar-cab">${OLA}<h2>Marejadas · Perspectiva a 10 días</h2><span class="mar-etq">Estimación automática · No constituye aviso oficial</span>
      <button type="button" class="mar-min" aria-label="Minimizar panel" title="Minimizar / ampliar">▾</button><button type="button" class="mar-cerrar" aria-label="Cerrar panel">✕</button></div>
    <div class="mar-ley"><span><i></i>Sin marejadas</span><span><i class="m1"></i>Marejadas</span><span><i class="m2"></i>Marejadas anormales</span><span><i class="mav"></i>Aviso oficial vigente</span><span><b class="mar-sic">☾</b> Sicigias (±1 día)</span></div>
    <p class="mar-sub" aria-live="polite">Cargando…</p>
    <div class="mar-tabla-wrap"></div>
    <p class="mar-lectura"><span><b>2–2,5</b> altura significativa combinada de todo el mar (m)</span><span><b>0,7 m · 20 s · NW</b> altura, período y procedencia del tren más largo del día</span></p>
    <p class="mar-mapa" aria-live="polite"></p>
    <div class="mar-det" aria-live="polite"><p class="mar-ayuda">Selecciona una celda para ver el oleaje que la determina, o una fecha para verla en el mapa.</p></div>
    <details class="mar-crit"><summary>Criterios y fuentes</summary><div></div></details>`;
  const wrap = document.getElementById('mapWrap');
  wrap.appendChild(card);
  L.DomEvent.disableClickPropagation(card); L.DomEvent.disableScrollPropagation(card);
  const sub = card.querySelector('.mar-sub'), tablaWrap = card.querySelector('.mar-tabla-wrap'), det = card.querySelector('.mar-det'), crit = card.querySelector('.mar-crit div'), pieMapa = card.querySelector('.mar-mapa'), boton = document.getElementById('btnAlertaMar');
  const grupo = L.layerGroup();
  let datos = null, sel = null, cargado = 0, diaMapa = null, encuadrado = false;

  card.querySelector('.mar-cerrar').onclick = () => cerrar();
  card.querySelector('.mar-min').onclick = () => card.classList.toggle('mar-minimizada');

  function cerrar() { card.hidden = true; wrap.classList.remove('mar-abierto'); if (boton) boton.classList.remove('on'); map.removeLayer(grupo); }

  // Parte del mapa que queda libre: a la derecha del panel en pantalla ancha, debajo en tableta y teléfono
  function encuadrar(puntos, maxZoom) {
    if (!puntos.length) return;
    const W = wrap.clientWidth, H = wrap.clientHeight, w = card.offsetLeft + card.offsetWidth, a = card.offsetTop + card.offsetHeight;
    const izq = W - w > 200 ? w + 10 : 0, arr = !izq && H - a > 180 ? a + 10 : 0;
    map.fitBounds(L.latLngBounds(puntos).pad(0.06), { maxZoom, paddingTopLeft: [izq, arr], paddingBottomRight: [10, 10] });
  }

  // Zonas en el mapa: celdas de 0,25° del modelo evaluadas en cada zona, con la categoría del día elegido
  function pintarMapa() {
    grupo.clearLayers();
    if (!datos || diaMapa == null) { pieMapa.textContent = ''; return; }
    datos.zonas.forEach((z, zi) => {
      if (!z.puntos.length) return;
      const c = z.celdas[diaMapa], k = CAT[c.cat] || CAT[0], esSel = sel && sel[0] === zi;
      const forma = L.polygon(z.puntos.map(([la, lo]) => [[la - .125, lo - .125], [la - .125, lo + .125], [la + .125, lo + .125], [la + .125, lo - .125]]),
        { stroke: true, weight: esSel ? 2.5 : 1, color: k.color || '#5fb0ff', fillColor: k.color || '#5fb0ff', fillOpacity: esSel ? .85 : .6 });
      forma.bindTooltip(`${escH(z.id)} · ${escH(z.nombre)}<br>${escH(diaMes(c.fecha))}: ${k.txt}${c.rango ? ` · ${rangoTxt(c)} m` : ''}`, { sticky: true });
      forma.on('click', () => elegir(zi, diaMapa)); forma.addTo(grupo);
      // Etiqueta al oeste de la zona, a la altura de su punto medio
      const la = z.puntos.reduce((s, q) => s + q[0], 0) / z.puntos.length;
      const cerca = z.puntos.filter(q => Math.abs(q[0] - la) < .5), lo = Math.min(...(cerca.length ? cerca : z.puntos).map(q => q[1]));
      L.marker([la, lo], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'mar-pin', iconSize: [34, 24], iconAnchor: [38, 12], html: `<b class="${k.cls}">${escH(z.id)}</b>` }) }).addTo(grupo);
    });
    pieMapa.innerHTML = `Mapa: condición estimada del <b>${escH(fechaLarga(datos.fechas[diaMapa]))}</b> en las celdas evaluadas de cada zona.`;
    tablaWrap.querySelectorAll('.mar-dia').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.i === diaMapa)));
    if (!card.hidden && !map.hasLayer(grupo)) grupo.addTo(map);
  }

  async function cargar() {
    try {
      const r = await fetch('api/marejadas?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      datos = await r.json(); cargado = Date.now();
    } catch (e) {
      datos = null;
      sub.textContent = 'Aún no hay una corrida procesada o no se pudo leer el archivo. Se genera con cada corrida nueva de GFS-Wave (cuatro al día).';
      tablaWrap.innerHTML = ''; return;
    }
    pintar();
  }

  function pintar() {
    const d = datos, h0 = hoy();
    const idxs = d.fechas.map((f, i) => [f, i]).filter(([f]) => f >= h0);
    const gen = new Date(d.generado), viejo = Date.now() - gen > 18 * 3600e3;
    const anio = f => f.slice(0, 4), f0 = d.fechas[0], f1 = d.fechas[d.fechas.length - 1], fCor = d.corrida.slice(0, 10);
    sub.innerHTML = `${escH(d.fuente)} · Corrida: <b>${escH(diaMes(fCor))} ${anio(fCor)}, ${escH(d.corrida.slice(11, 13))} UTC</b> · Válido: ${escH(diaMes(f0))} ${anio(f0)} – ${escH(diaMes(f1))} ${anio(f1)} · Procesada: ${escH(horaChile(d.generado))} (hora Chile).`
      + ` Costa hasta ${d.zona_contigua_mn} mn y alrededor de cada isla.`
      + (viejo ? ' <b class="mar-viejo">Datos con más de 18 h: la corrida no se ha actualizado.</b>' : '');
    const sic = new Set(d.dias_sicigia || []);
    // Encabezado de plazos: ≤ 48 h, alerta preventiva (2 a 4 días) y perspectiva (5 a 9 días)
    const grupoDe = i => i < 2 ? 0 : i < 5 ? 1 : 2;
    const tramos = [];
    idxs.forEach(([, i]) => { const g = grupoDe(i); if (!tramos.length || tramos[tramos.length - 1].g !== g) tramos.push({ g, n: 1 }); else tramos[tramos.length - 1].n++; });
    const nombresG = ['≤ 48 h', 'Alerta preventiva', 'Perspectiva'];
    let html = `<table class="mar-tabla"><thead><tr><th></th>${tramos.map(t => `<th colspan="${t.n}" class="mar-g${t.g}"><span>${nombresG[t.g]}</span></th>`).join('')}</tr>`
      + `<tr><th class="mar-z">Zona</th>${idxs.map(([f, i]) => `<th><button type="button" class="mar-dia" data-i="${i}" aria-pressed="false" title="Ver en el mapa: ${escH(fechaLarga(f))}${sic.has(f) ? ' · sicigias' : ''}"><b>${escH(diaMes(f))}</b><span>${escH(diaSem(f))}</span>${sic.has(f) ? '<i class="mar-sic">☾</i>' : ''}</button></th>`).join('')}</tr></thead><tbody>`;
    d.zonas.forEach((z, zi) => {
      html += `<tr><th class="mar-z" title="${escH(z.nombre)}"><div><b>${escH(z.id)}</b><span>${escH(nombreCorto(z.nombre))}</span></div></th>`;
      idxs.forEach(([f, i]) => {
        const c = z.celdas[i], k = CAT[c.cat] || CAT[0], p = c.persistencia || [0, 0];
        const esSel = sel && sel[0] === zi && sel[1] === i;
        const tit = `${z.nombre} · ${fechaLarga(f)}: ${c.aviso ? 'AVISO OFICIAL VIGENTE · ' : ''}${k.txt}${c.cat ? ` (${num(c.hs)} m, ${c.origen})` : ''}${c.rango ? ` · oleaje ${rangoTxt(c)} m` : ''}${c.tp_largo ? ` · tren más largo ${c.hs_largo == null ? '' : num(c.hs_largo) + ' m, '}${Math.round(c.tp_largo)} s${c.dir_largo == null ? '' : ' del ' + rosa(c.dir_largo)}` : ''}${c.cat && p[1] > 1 ? ` · ${p[0]} de ${p[1]} corridas` : ''}${c.aviso ? ' · aviso oficial vigente' : ''}`;
        html += `<td><button type="button" class="mar-c ${k.cls}${c.aviso ? ' mav' : ''}${esSel ? ' sel' : ''}" data-z="${zi}" data-i="${i}" title="${escH(tit)}" aria-label="${escH(tit)}">`
          + `${c.rango ? `<b>${rangoTxt(c)}<u> m</u></b>` : '<b>–</b>'}${c.tp_largo ? `<small${c.tp_largo >= 14 ? ' class="largo"' : ''}>${c.hs_largo == null ? '' : `<span>${num(c.hs_largo)} m</span><i>·</i>`}<span>${Math.round(c.tp_largo)} s${c.dir_largo == null ? '' : '<i>·</i><em> </em>' + rosa(c.dir_largo)}</span></small>` : ''}</button></td>`;
      });
      html += '</tr>';
    });
    tablaWrap.innerHTML = html + '</tbody></table>';
    tablaWrap.querySelectorAll('.mar-dia').forEach(b => b.onclick = () => { if (sel) elegir(sel[0], +b.dataset.i, true); else { diaMapa = +b.dataset.i; pintarMapa(); } });
    tablaWrap.querySelectorAll('.mar-c').forEach(b => b.onclick = () => elegir(+b.dataset.z, +b.dataset.i));
    const cr = d.criterios || {};
    crit.innerHTML = `<p><b>Marejadas:</b></p><ul>${(cr.marejadas || []).map(x => `<li>${escH(x)}</li>`).join('')}</ul>`
      + `<p><b>Marejadas anormales:</b></p><ul>${(cr.anormales || []).map(x => `<li>${escH(x)}</li>`).join('')}</ul>`
      + `<p><b>Notas:</b></p><ul>${(cr.notas || []).map(x => `<li>${escH(x)}</li>`).join('')}</ul>`
      + `<p>La confianza se indica como el número de corridas recientes (hasta 4) que muestran marejadas ese día. Fuente de los criterios: ${escH(cr.fuente || '')}. Modelo: ${escH(d.fuente)}. Fases lunares calculadas con las fórmulas de Meeus (precisión de minutos).</p>`;
    if (sel && !idxs.some(([, i]) => i === sel[1])) sel = null;
    if (!sel && !idxs.some(([, i]) => i === diaMapa)) diaMapa = idxs.length ? idxs[0][1] : null;
    if (sel) elegir(sel[0], sel[1], true); else pintarMapa();
    if (!encuadrado && !card.hidden) { encuadrado = true; encuadrar(d.zonas.filter(z => z.id !== 'RN').flatMap(z => z.puntos), 8); }
  }

  function elegir(zi, i, sinZoom) {
    sel = [zi, i];
    tablaWrap.querySelectorAll('.mar-c.sel').forEach(b => b.classList.remove('sel'));
    const btn = tablaWrap.querySelector(`.mar-c[data-z="${zi}"][data-i="${i}"]`); if (btn) btn.classList.add('sel');
    const z = datos.zonas[zi], c = z.celdas[i], k = CAT[c.cat] || CAT[0], p = c.persistencia || [0, 0];
    const sic = (datos.dias_sicigia || []).includes(c.fecha);
    let t = `<h3>${escH(z.nombre)} · ${escH(fechaLarga(c.fecha))}</h3>`;
    t += c.aviso
      ? `<div class="mar-oficial"><b>Aviso oficial vigente</b><span>${escH(c.aviso)} · Autoridad Marítima</span></div>`
      : `<p class="mar-nota mar-sinav">Sin aviso oficial vigente para esta zona y día.</p>`;
    t += `<p class="mar-rotulo">Estimación automática · WAVEWATCH III</p><p class="mar-cat ${k.cls}">${escH(k.txt)}</p>`;
    if (c.aviso && !c.cat) t += '<p class="mar-nota mar-prevalece">El criterio automático no se activó en esta zona y día. El aviso oficial sigue vigente y prevalece sobre esta estimación.</p>';
    if (c.cat) {
      t += `<dl><dt>Origen</dt><dd>${escH(c.origen)}</dd>`
        + `<dt>Altura significativa</dt><dd>${num(c.hs)} m (${escH(escala(c.hs))})</dd>`
        + (c.rango ? `<dt>Oleaje en la zona</dt><dd>${rangoTxt(c)} m (${escH(escala(c.rango[0]))} a ${escH(escala(c.rango[1]))}) · altura combinada de todos los sistemas</dd>` : '')
        + (c.tp_largo ? `<dt>Tren más largo</dt><dd>${c.hs_largo == null ? '' : `${num(c.hs_largo)} m · `}${Math.round(c.tp_largo)} s${c.dir_largo == null ? '' : ` del ${rosa(c.dir_largo)} (${c.dir_largo}°)`}${c.tp_largo >= 14 ? ' · mar de fondo de período largo' : ''}</dd>` : '')
        + `<dt>Período medio</dt><dd>${c.tp == null ? '–' : num(c.tp) + ' s'}</dd>`
        + `<dt>Procedencia</dt><dd>${c.dir == null ? '–' : c.dir + '° (' + rosa(c.dir) + ')'}</dd>`
        + `<dt>Punto del máximo</dt><dd>${dm(c.lat, 'N', 'S')} · ${dm(c.lon, 'E', 'W')}</dd>`
        + `<dt>Hora del máximo</dt><dd>${escH(horaChile(c.valido))} (hora Chile, plazo ${c.fhr} h)</dd>`
        + `<dt>Persistencia</dt><dd>${p[1] ? `${p[0]} de ${p[1]} corridas recientes` : 'primera corrida'}</dd></dl>`;
      if (c.cobertura) t = t.replace('</dl>', `<dt>Extensión</dt><dd>${c.cobertura[0]} de ${c.cobertura[1]} puntos de la zona cumplen el criterio (se exige el 10 %)</dd></dl>`);
    } else if (c.hs != null) {
      t += `<p>${c.rango ? `Oleaje en la zona: ${rangoTxt(c)} m (${escH(escala(c.rango[0]))} a ${escH(escala(c.rango[1]))}). ` : ''}Mayor altura de mar de fondo o de viento: ${num(c.hs)} m, bajo los criterios de emisión.</p>`;
    }
    if (!c.cat && c.cerca && Object.keys(c.cerca).length) {
      const U = Object.assign({}, datos.umbrales || {}, (datos.umbrales_zona || {})[z.id] || {});
      const c2 = Object.assign({}, c.cerca); if (c2.viento_sw != null && c2.viento_ssw == null) { c2.viento_ssw = c2.viento_sw; }
      const CER = [['fondo_sw', 'Mar de fondo del SW/W', U.fondo_sw_marejadas],
                   ['fondo_nw', 'Mar de fondo del NW/W', U.fondo_nw_marejadas],
                   ['viento_nw', 'Mar de viento del NW/W', U.viento_nw_anormales],
                   ['viento_ssw', 'Mar de viento del S/SW', U.viento_ssw_marejadas]];
      const fil = CER.filter(([g, , u]) => c2[g] != null && u != null)
        .map(([g, nom, u]) => `<dt>${nom}</dt><dd>${num(c2[g])} m · faltan ${num(Math.max(0, u - c2[g]))} m para los ${num(u)} m del umbral</dd>`);
      if (fil.length) t += `<p class="mar-rotulo">Por qué no se activó</p><dl class="mar-cerca">${fil.join('')}</dl>`
        + `<p class="mar-nota">Mayor altura de cada sector en la zona durante el día. ${c.cobertura ? `${c.cobertura[0]} de ${c.cobertura[1]} puntos cumplen algún criterio.` : ''}</p>`;
    }
    if (sic) t += '<p class="mar-nota">Día a ±1 día de sicigias (luna nueva o llena): la O.P.I. pide considerarlo al evaluar marejadas anormales.</p>';
    const plazo = i < 2 ? 'Plazo menor que las 48 h de antelación que exige la O.P.I. para emitir el aviso.' : i < 5 ? 'Alerta preventiva: plazo de 2 a 4 días.' : 'Perspectiva: plazo de 5 a 9 días; la confianza disminuye con el plazo.';
    t += `<p class="mar-nota">${plazo}</p>`;
    det.innerHTML = t;
    // Mapa: todas las zonas en el día elegido y el punto del máximo de la zona seleccionada
    diaMapa = i; pintarMapa();
    if (c.cat && c.lat != null) {
      L.circleMarker([c.lat, c.lon], { radius: 9, weight: 3, color: '#fff', fillColor: k.color, fillOpacity: 1 })
        .bindTooltip(`${k.txt}: ${num(c.hs)} m · ${c.origen}`, { direction: 'top' }).addTo(grupo);
    }
    if (!sinZoom) {
      encuadrar(z.puntos, 8);
      // El detalle queda bajo la tabla: el panel se desplaza lo justo para mostrarlo
      const falta = Math.min(det.offsetTop + det.offsetHeight + 12 - card.clientHeight, det.offsetTop - 60);
      if (falta > card.scrollTop) card.scrollTo({ top: falta, behavior: 'smooth' });
    }
  }

  return {
    abrir() {
      card.hidden = false; card.classList.remove('mar-minimizada'); wrap.classList.add('mar-abierto'); if (boton) boton.classList.add('on');
      encuadrado = false;
      if (!datos || Date.now() - cargado > 10 * 60e3) cargar(); else pintar();
    },
    cerrar,
    get abierto() { return !card.hidden; }
  };
}
