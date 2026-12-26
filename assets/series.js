// Comparar modelos: series de índices de trombas de GFS, IFS, MONAN y WRF en puntos piloto (data/series_puntos.json)
(() => {
  'use strict';
  const MOD = {
    gfs: { n: 'GFS 0,25°', c: '#5fb0ff' },
    ecmwf: { n: 'ECMWF IFS 0,25°', c: '#f2c230' },
    monan: { n: 'MONAN 3–12 km', c: '#6fd98a' },
    wrf: { n: 'WRF propio 3 km', c: '#ff7ab6' },
  };
  const VARS_GRAF = ['nst', 'stp', 'sherbe', 'mlcape', 'mlcin', 'dT', 'dT_oisst', 'srh500', 'ebsmu_kt', 'mllcl'];
  const raiz = document.getElementById('spCont');
  let D = null, sitio = null, activos = new Set(Object.keys(MOD));
  try { const g = JSON.parse(localStorage.getItem('sp_estado') || 'null'); if (g) { sitio = g.sitio; if (g.activos) activos = new Set(g.activos); } } catch (e) {}
  const guardar = () => { try { localStorage.setItem('sp_estado', JSON.stringify({ sitio, activos: [...activos] })); } catch (e) {} };
  const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nf = (v, d) => v == null || !isFinite(v) ? 's/d' : v.toLocaleString('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d });
  const hCL = t => new Date(t).toLocaleString('es-CL', { timeZone: 'America/Santiago', weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(/\./g, '');
  const corr = c => c ? c.replace(/^(\d{4})-(\d\d)-(\d\d)T(\d\d)Z$/, '$3/$2 $4 UTC') : 's/d';
  const decim = k => ({ nst: 2, stp: 2, sherbe: 2, dT: 1, dT_oisst: 1 }[k] ?? 0);

  async function iniciar() {
    raiz.innerHTML = '<p class="sp-nota">Cargando las series…</p>';
    try {
      const r = await fetch('data/series_puntos.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      D = await r.json();
    } catch (e) { raiz.innerHTML = '<p class="sp-nota">Aún no hay series publicadas. Se generan con cada actualización de los modelos.</p>'; return; }
    if (!D.sitios.some(s => s.id === sitio)) sitio = D.sitios[0].id;
    pintar();
    let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (!raiz.closest('[hidden]')) graficos(); }, 150); });
  }

  function pintar() {
    const S = D.sitios.find(s => s.id === sitio);
    const chips = D.sitios.map(s => `<button type="button" class="sp-chip" data-s="${s.id}" aria-pressed="${s.id === sitio}">${escH(s.nombre)}</button>`).join('');
    const leyenda = Object.entries(MOD).map(([m, o]) => {
      const hay = S.modelos[m], on = activos.has(m) && hay;
      return `<button type="button" class="sp-mod" data-m="${m}" aria-pressed="${!!on}" ${hay ? '' : 'disabled title="Sin punto de este modelo a menos de ' + D.max_km + ' km"'}><i style="background:${o.c}"></i>${o.n}</button>`;
    }).join('');
    raiz.innerHTML = `<div class="sp-chips" role="group" aria-label="Punto piloto">${chips}</div>
      <div class="sp-mods" role="group" aria-label="Modelos">${leyenda}</div>
      ${resumen(S)}
      <div class="sp-graf" id="spGraf"></div>
      ${tablaPuntos(S)}`;
    const elegido = raiz.querySelector('.sp-chip[aria-pressed="true"]');
    if (elegido) elegido.parentElement.scrollLeft = elegido.offsetLeft - 40;
    raiz.querySelectorAll('.sp-chip').forEach(b => b.onclick = () => { sitio = b.dataset.s; guardar(); pintar(); });
    raiz.querySelectorAll('.sp-mod').forEach(b => b.onclick = () => { const m = b.dataset.m; activos.has(m) ? activos.delete(m) : activos.add(m); guardar(); pintar(); });
    graficos();
  }

  // Picos del período por modelo: NST máximo y STP mínimo, con su hora
  function resumen(S) {
    const filas = Object.keys(MOD).filter(m => S.modelos[m]).map(m => {
      const M = S.modelos[m], pico = (k, max) => {
        const x = M.series[k]; if (!x) return null;
        let j = -1; x.forEach((v, i) => { if (v != null && Date.parse(M.valida[i]) >= Date.now() - 3 * 3600e3 && (j < 0 || (max ? v > x[j] : v < x[j]))) j = i; });
        return j < 0 ? null : [x[j], M.valida[j]];
      };
      const n = pico('nst', true), s = pico('stp', false);
      const celda = (p, umb, max, d) => !p ? '<td>s/d</td>' : `<td class="${(max ? p[0] > umb : p[0] <= umb) ? 'sp-alto' : ''}">${nf(p[0], d)}<small>${escH(hCL(p[1]))}</small></td>`;
      return `<tr><th><i style="background:${MOD[m].c}"></i>${MOD[m].n}</th>${celda(n, 1, true, 2)}${celda(s, -0.1, false, 2)}</tr>`;
    }).join('');
    return `<table class="sp-res"><caption>Valores extremos desde hace 3 h hasta el último plazo</caption><thead><tr><th>Modelo</th><th>NST máximo</th><th>STP mínimo</th></tr></thead><tbody>${filas}</tbody></table>`;
  }

  function tablaPuntos(S) {
    const filas = Object.keys(MOD).filter(m => S.modelos[m]).map(m => {
      const M = S.modelos[m];
      return `<tr><th><i style="background:${MOD[m].c}"></i>${MOD[m].n}</th><td>${corr(D.modelos[m].corrida)}</td><td>${nf(M.lat, 2)}°, ${nf(M.lon, 2)}°</td><td>${nf(M.dist_km, 1)} km</td></tr>`;
    }).join('');
    return `<details class="sp-det"><summary>Puntos usados y corridas</summary>
      <table class="sp-res"><thead><tr><th>Modelo</th><th>Corrida</th><th>Punto de mar</th><th>Distancia</th></tr></thead><tbody>${filas}</tbody></table>
      <p class="sp-nota">Punto pedido: ${nf(S.lat, 3)}°, ${nf(S.lon, 3)}°. Cada modelo usa su punto de mar más cercano, a menos de ${D.max_km} km. GFS, IFS y WRF están en la misma malla de 0,25° (unos 25 km), así que en las bahías ese punto puede quedar mar afuera. El WRF resume en cada punto sus celdas de 3 km: STP y CIN con el mínimo; NST, SHERBE y VGP con el máximo; el resto con la media. Por eso su NST tiende a salir más alto que el de un modelo de 25 km. MONAN usa su celda más cercana, de 3 a 12 km, fuera de la zona de borde.</p></details>`;
  }

  function graficos() {
    const cont = document.getElementById('spGraf'); if (!cont) return;
    const S = D.sitios.find(s => s.id === sitio);
    const ms = Object.keys(MOD).filter(m => activos.has(m) && S.modelos[m]);
    let t0 = Infinity, t1 = -Infinity;
    ms.forEach(m => S.modelos[m].valida.forEach(v => { const t = Date.parse(v); t0 = Math.min(t0, t); t1 = Math.max(t1, t); }));
    if (!ms.length || !isFinite(t0)) { cont.innerHTML = '<p class="sp-nota">Elige al menos un modelo.</p>'; return; }
    t0 = Math.max(t0, Date.now() - 12 * 3600e3);
    const vars = D.variables.filter(v => VARS_GRAF.includes(v.k) && ms.some(m => S.modelos[m].series[v.k]));
    cont.innerHTML = vars.map(v => `<figure class="sp-fig" data-k="${v.k}"><figcaption>${escH(v.nombre)}${v.unidad ? ' <span>(' + escH(v.unidad) + ')</span>' : ''}${v.umbral != null ? ` <span class="sp-umb">umbral ${v.lado === '<=' ? '≤' : '>'} ${nf(v.umbral, 1)}</span>` : ''}</figcaption><div class="sp-svg"></div><div class="sp-tip" hidden></div></figure>`).join('');
    cont.querySelectorAll('.sp-fig').forEach(f => grafico(f, D.variables.find(v => v.k === f.dataset.k), S, ms, t0, t1));
  }

  function grafico(fig, v, S, ms, t0, t1) {
    const box = fig.querySelector('.sp-svg'), W = Math.max(260, box.clientWidth || 300), H = 150, L = 44, R = 8, T = 8, B = 22;
    const ser = ms.map(m => ({ m, pts: S.modelos[m].valida.map((t, i) => [Date.parse(t), S.modelos[m].series[v.k]?.[i]]).filter(p => p[1] != null && p[0] >= t0 && p[0] <= t1) })).filter(s => s.pts.length);
    let y0 = Infinity, y1 = -Infinity;
    ser.forEach(s => s.pts.forEach(p => { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }));
    if (v.umbral != null) { y0 = Math.min(y0, v.umbral); y1 = Math.max(y1, v.umbral); }
    if (['nst', 'sherbe', 'mlcape', 'srh500', 'ebsmu_kt', 'mllcl'].includes(v.k)) y0 = Math.min(y0, 0);
    if (['stp', 'mlcin'].includes(v.k)) y1 = Math.max(y1, 0);
    if (!isFinite(y0)) { y0 = 0; y1 = 1; }
    if (y1 - y0 < 1e-6) { y1 += 0.5; y0 -= 0.5; }
    const pad = (y1 - y0) * 0.08; y0 -= pad; y1 += pad;
    const X = t => L + (t - t0) / (t1 - t0) * (W - L - R), Y = y => T + (y1 - y) / (y1 - y0) * (H - T - B);
    let g = '';
    // marcas del eje y
    const paso = (() => { const r = (y1 - y0) / 4, p = 10 ** Math.floor(Math.log10(r)), n = r / p; return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p; })();
    for (let y = Math.ceil(y0 / paso) * paso; y <= y1; y += paso) {
      const d = paso < 1 ? (paso < 0.1 ? 2 : 1) : 0;
      g += `<line x1="${L}" x2="${W - R}" y1="${Y(y)}" y2="${Y(y)}" class="sp-gr"/><text x="${L - 5}" y="${Y(y) + 3.5}" class="sp-ty" text-anchor="end">${nf(Math.abs(y) < paso / 1e3 ? 0 : y, d)}</text>`;
    }
    // medianoches de Chile
    const dia = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', weekday: 'short', day: 'numeric' });
    const hora = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', hour: 'numeric', hourCycle: 'h23' });
    for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) {
      const h = +hora.format(t);
      if (h === 0) g += `<line x1="${X(t)}" x2="${X(t)}" y1="${T}" y2="${H - B}" class="sp-gd"/><text x="${X(t) + 3}" y="${H - 7}" class="sp-tx">${dia.format(t).replace(/\./g, '')}</text>`;
      else if (h === 12 && t1 - t0 < 4 * 86400e3) g += `<line x1="${X(t)}" x2="${X(t)}" y1="${H - B}" y2="${H - B + 4}" class="sp-gd"/>`;
    }
    if (v.umbral != null) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v.umbral)}" y2="${Y(v.umbral)}" class="sp-umbl"/>`;
    if (y0 < 0 && y1 > 0 && v.umbral !== 0) g += `<line x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}" class="sp-cero"/>`;
    const ahora = Date.now();
    if (ahora > t0 && ahora < t1) g += `<line x1="${X(ahora)}" x2="${X(ahora)}" y1="${T}" y2="${H - B}" class="sp-ahora"/><text x="${X(ahora) + 3}" y="${T + 9}" class="sp-tx">ahora</text>`;
    ser.forEach(s => {
      const c = MOD[s.m].c;
      g += `<polyline fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" points="${s.pts.map(p => X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ')}"/>`;
      if (s.pts.length < 40) g += s.pts.map(p => `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="2.2" fill="${c}"/>`).join('');
    });
    g += `<line class="sp-cur" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escH(v.nombre)} por modelo">${g}</svg>`;
    // Lectura de valores: el plazo de cada modelo más cercano a la hora bajo el cursor
    const svg = box.querySelector('svg'), cur = svg.querySelector('.sp-cur'), tip = fig.querySelector('.sp-tip');
    const mover = e => {
      const rc = svg.getBoundingClientRect(), x = (e.clientX - rc.left) * W / rc.width;
      if (x < L || x > W - R) { salir(); return; }
      const t = t0 + (x - L) / (W - L - R) * (t1 - t0);
      const fil = ser.map(s => { let b = s.pts[0]; s.pts.forEach(p => { if (Math.abs(p[0] - t) < Math.abs(b[0] - t)) b = p; }); return Math.abs(b[0] - t) <= 3.1 * 3600e3 ? [s.m, b] : null; }).filter(Boolean);
      if (!fil.length) { salir(); return; }
      cur.setAttribute('x1', X(fil[0][1][0])); cur.setAttribute('x2', X(fil[0][1][0])); cur.setAttribute('visibility', 'visible');
      tip.innerHTML = `<b>${escH(hCL(fil[0][1][0]))}</b>` + fil.map(([m, p]) => `<span><i style="background:${MOD[m].c}"></i>${MOD[m].n.split(' ')[0]} ${nf(p[1], decim(v.k))}</span>`).join('');
      tip.hidden = false;
    };
    const salir = () => { cur.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    svg.addEventListener('pointermove', mover); svg.addEventListener('pointerdown', mover); svg.addEventListener('pointerleave', salir);
  }

  window.iniciarSeries = () => { if (!D) iniciar(); else graficos(); };
})();
