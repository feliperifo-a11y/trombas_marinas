// Pestaña Pronósticos: pronóstico escrito de diez bahías desde el WRF propio (scripts/pronosticos_wrf.py).
// Los datos los publica el equipo que corre el WRF en MeteoIA, una vez al día.
(function () {
  const URL_PR = 'https://meteoia.cl/data/nubes_mia/trombas/pronosticos_wrf.json';
  const OFICIAL = { 'Constitución': 'constitucion', 'Lirquén': 'lirquen', 'Talcahuano': 'talcahuano', 'San Vicente': 'san-vicente', 'Coronel': 'coronel',
    'Lota': 'lota', 'Lebu': 'lebu', 'Puerto Saavedra': 'puerto-saavedra', 'Mehuín': 'mehuin', 'Corral': 'corral' };
  const RUMBOS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const TZ = 'America/Santiago';
  let datos = null, pidiendo = false, leido = 0, sel = 'Talcahuano';
  const $ = id => document.getElementById(id);
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const local = (iso, o) => new Intl.DateTimeFormat('es-CL', { timeZone: TZ, hourCycle: 'h23', ...o }).format(new Date(iso));
  const dia = iso => local(iso, { weekday: 'long', day: 'numeric' });
  const hora = iso => local(iso, { hour: '2-digit', minute: '2-digit' });
  const coma = (x, d) => x == null ? '–' : x.toFixed(d).replace('.', ',');

  function tarjeta(p) {
    const c = el('section', 'card'), dl = el('dl');
    const d0 = dia(p.desde), d1 = dia(p.hasta);
    c.append(el('h3', '', d0 === d1 ? `${d0}, ${hora(p.desde)} a ${hora(p.hasta)}` : `${d0} ${hora(p.desde)} a ${d1} ${hora(p.hasta)}`));
    const fila = (k, v) => { if (v) dl.append(el('dt', '', k), el('dd', '', v)); };
    fila('Situación sinóptica', p.sinoptica);
    fila('Nubosidad', p.nubosidad);
    fila('Visibilidad', p.visibilidad);
    fila('Fenómeno', p.fenomeno);
    fila('Viento', p.viento);
    fila('Mar', p.mar || 'SIN DATO');
    fila('Mar en bahía', p.mar_bahia);
    fila('Temperatura sobre el mar', `${p.tmin} a ${p.tmax} °C`);
    c.append(dl);
    return c;
  }

  function tabla(b) {
    const c = el('section', 'card'), caja = el('div', 'pr-tabla'), t = el('table'), h = el('thead'), tr = el('tr'), cu = el('tbody');
    const bahia = b.evolucion.some(f => f[10] != null);
    c.append(el('h2', '', 'Evolución cada 3 horas'));
    const col = ['Hora local', 'Viento kt', 'Racha kt', 'Nubes %', 'Lluvia mm/3 h', 'Visib. km', 'Presión hPa', 'Temp. °C', 'Ola oceánica m'].concat(bahia ? ['Ola bahía m'] : []);
    for (const x of col) { const th = el('th', '', x); th.scope = 'col'; tr.append(th); }
    h.append(tr);
    for (const f of b.evolucion) {
      const r = el('tr');
      const v = [local(f[0], { weekday: 'short', day: 'numeric' }) + ' ' + hora(f[0]), `${RUMBOS[Math.round(f[1] / 22.5) % 16]} ${f[2]}`, f[3], f[4], coma(f[5], 1),
        coma(f[6], f[6] < 10 ? 1 : 0), coma(f[7], 0), f[8], coma(f[9], 1)].concat(bahia ? [coma(f[10], 1)] : []);
      for (const x of v) r.append(el('td', '', x));
      cu.append(r);
    }
    t.append(h, cu); caja.append(t); caja.tabIndex = 0; caja.setAttribute('role', 'region'); caja.setAttribute('aria-label', 'Evolución cada 3 horas');
    c.append(caja, el('p', 'pr-pie', 'La ola oceánica (GFS-Wave) viene cada 6 horas; un guion indica que no hay dato a esa hora.'));
    return c;
  }

  function informe(b) {
    const c = el('section', 'card'), h = el('h2', '', 'Texto completo'), bt = el('button', 'pr-copiar', 'Copiar');
    const pre = el('pre', 'pr-texto', b.texto);
    bt.type = 'button';
    bt.onclick = async () => {
      try { await navigator.clipboard.writeText(b.texto); bt.textContent = 'Copiado'; }
      catch (e) { const r = document.createRange(); r.selectNodeContents(pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r); bt.textContent = 'Texto seleccionado'; }
      setTimeout(() => { bt.textContent = 'Copiar'; }, 2500);
    };
    h.append(bt); c.append(h, pre);
    return c;
  }

  function pintar() {
    const caja = $('prCuerpo'), b = datos.bahias.find(x => x.nombre === sel) || datos.bahias[0];
    sel = b.nombre;
    $('prBahias').replaceChildren(...datos.bahias.map(x => {
      const n = el('button', '', x.nombre); n.type = 'button'; n.setAttribute('aria-pressed', x.nombre === sel);
      n.onclick = () => { sel = x.nombre; pintar(); [...$('prBahias').children].find(y => y.textContent === sel).focus(); };
      return n;
    }));
    const ini = new Date(datos.corrida.replace(/T(\d\d)Z$/, 'T$1:00:00Z'));
    const nodos = [el('h2', 'pr-tit', `Bahía de ${b.nombre}`),
      el('p', 'pr-sub', `WRF ${b.resolucion}, corrida ${datos.corrida.slice(8, 10)}/${datos.corrida.slice(5, 7)} ${datos.corrida.slice(11, 13)} UTC. Generado el ${dia(datos.generado)} a las ${hora(datos.generado)}. Hora de Chile continental.`)];
    if (Date.now() - ini > 36 * 3600e3) nodos.push(el('p', 'pr-viejo', 'Este pronóstico es de una corrida antigua: todavía no hay una más nueva publicada.'));
    const per = el('div', 'pr-periodos'); per.append(...b.periodos.map(tarjeta));
    const pie = el('p', 'pr-pie'), a = el('a', '', `Pronóstico oficial de ${b.nombre} ↗`);
    a.href = `https://meteoarmada.directemar.cl/meteo/${OFICIAL[b.nombre] || ''}`; a.target = '_blank'; a.rel = 'noopener';
    pie.append(a, document.createElement('br'), [datos.fuente, datos.oleaje, datos.swan && b.periodos.some(p => p.mar_bahia) ? datos.swan : ''].filter(Boolean).join('. ') + '.');
    nodos.push(per, informe(b), tabla(b), pie);
    caja.replaceChildren(...nodos);
  }

  window.iniciarPronosticos = async function () {
    if (pidiendo || (datos && Date.now() - leido < 20 * 60e3)) return;
    pidiendo = true;
    try {
      const r = await fetch(window.PRONOSTICOS_URL || `${URL_PR}?t=${Math.floor(Date.now() / 6e5)}`);
      if (!r.ok) throw new Error(r.status);
      datos = await r.json(); leido = Date.now();
      pintar();
    } catch (e) {
      if (!datos) $('prCuerpo').replaceChildren(el('p', 'pr-viejo', 'No se pudo cargar el pronóstico. Vuelve a abrir la pestaña en unos minutos.'));
    } finally { pidiendo = false; }
  };
})();
