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
  let D = null, sitio = null, activos = new Set(Object.keys(MOD)), tSel = null;
  const PERF = {};   // perfiles por modelo (data/perfiles_<modelo>.json), cargados a pedido
  try { const g = JSON.parse(localStorage.getItem('sp_estado') || 'null'); if (g) { sitio = g.sitio; if (g.activos) activos = new Set(g.activos); } } catch (e) {}
  const guardar = () => { try { localStorage.setItem('sp_estado', JSON.stringify({ sitio, activos: [...activos] })); } catch (e) {} };
  const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nf = (v, d) => v == null || !isFinite(v) ? 's/d' : (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d });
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
      <section class="sp-perf" id="spPerf" aria-label="Perfil vertical"></section>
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
    perfil();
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
    svg.addEventListener('pointermove', mover); svg.addEventListener('pointerleave', salir);
    // Tocar un gráfico elige también la hora del Skew-T
    svg.addEventListener('pointerdown', e => { mover(e); const x = (e.clientX - svg.getBoundingClientRect().left) * W / svg.getBoundingClientRect().width; if (x >= L && x <= W - R) { tSel = t0 + (x - L) / (W - L - R) * (t1 - t0); perfil(); } });
  }


  // ---------------- Skew-T y hodógrafa ----------------
  async function cargarPerfiles() {
    const lista = (D.perfiles || []).filter(m => !(m in PERF));
    await Promise.all(lista.map(m => fetch(`data/perfiles_${m}.json?t=` + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(60000) })
      .then(r => r.ok ? r.json() : null).catch(() => null).then(j => { PERF[m] = j; })));
  }
  const RDCP = 0.2857, LV = 2.501e6, RD = 287.04, CP = 1005.7, EPS = 0.622;
  const esat = tc => 6.112 * Math.exp(17.67 * tc / (tc + 243.5));
  const wsat = (tc, p) => EPS * esat(tc) / Math.max(p - esat(tc), 1e-3);
  // Gradiente pseudoadiabático dT/dp (K/hPa)
  function dTdp(tc, p) {
    const T = tc + 273.15, w = wsat(tc, p);
    return (RD * T + LV * w) / (p * (CP + LV * LV * w * EPS / (RD * T * T)));
  }
  function moist(tc, p0, p1, paso = -10) {
    const out = [[p0, tc]]; let t = tc;
    for (let p = p0; p > p1; p += paso) { const k1 = dTdp(t, p), k2 = dTdp(t + k1 * paso / 2, p + paso / 2); t += k2 * paso; out.push([p + paso, t]); }
    return out;
  }
  // Parcela de superficie: adiabática seca hasta el LCL (Bolton 1980) y luego pseudoadiabática
  function parcela(sup) {
    const [p, , t, td] = sup; if (p == null || t == null || td == null) return null;
    const T = t + 273.15, Td = td + 273.15;
    const Tl = 1 / (1 / (Td - 56) + Math.log(T / Td) / 800) + 56, pl = p * (Tl / T) ** (1 / RDCP);
    const seca = []; for (let q = p; q > pl; q -= 10) seca.push([q, T * (q / p) ** RDCP - 273.15]);
    seca.push([pl, Tl - 273.15]);
    return { lcl: pl, pts: seca.concat(moist(Tl - 273.15, pl, 200).slice(1)) };
  }
  function barba(x, y, u, v, c) {
    const kt = Math.hypot(u, v); if (!isFinite(kt)) return '';
    if (kt < 2.5) return `<circle cx="${x}" cy="${y}" r="3" fill="none" stroke="${c}" stroke-width="1.2"/>`;
    const a = Math.atan2(-u, -v), L = 24, dx = Math.sin(a), dy = -Math.cos(a);   // asta hacia de donde viene el viento
    const px = -dy, py = dx; let g = `<line x1="${x}" y1="${y}" x2="${x + dx * L}" y2="${y + dy * L}" stroke="${c}" stroke-width="1.3"/>`;
    let r = Math.round(kt / 5) * 5, pos = L;
    const tramo = (len, d) => { g += `<line x1="${x + dx * pos}" y1="${y + dy * pos}" x2="${x + dx * (pos + 2) + px * len}" y2="${y + dy * (pos + 2) + py * len}" stroke="${c}" stroke-width="1.3"/>`; pos -= d; };
    while (r >= 50) { g += `<polygon points="${x + dx * pos},${y + dy * pos} ${x + dx * (pos - 6)},${y + dy * (pos - 6)} ${x + dx * (pos - 3) + px * 9},${y + dy * (pos - 3) + py * 9}" fill="${c}"/>`; pos -= 8; r -= 50; }
    while (r >= 10) { tramo(9, 4); r -= 10; }
    if (r >= 5) { if (pos === L) pos -= 4; tramo(5, 4); }
    return g;
  }
  function plazoCercano(M, t) {
    let b = null; (M || []).forEach(p => { const d = Math.abs(Date.parse(p.valida) - t); if (d <= 1.6 * 3600e3 && (!b || d < Math.abs(Date.parse(b.valida) - t))) b = p; });
    return b;
  }
  async function perfil() {
    const cont = document.getElementById('spPerf'); if (!cont || !D) return;
    if (!(D.perfiles || []).length) { cont.innerHTML = ''; return; }
    if ((D.perfiles || []).some(m => !(m in PERF))) { cont.innerHTML = '<p class="sp-nota">Cargando los perfiles verticales…</p>'; await cargarPerfiles(); }
    const S = D.sitios.find(s => s.id === sitio);
    const ms = Object.keys(MOD).filter(m => activos.has(m) && PERF[m] && PERF[m].sitios[sitio]);
    if (!ms.length) { cont.innerHTML = '<h3>Perfil vertical</h3><p class="sp-nota">No hay perfiles de los modelos elegidos en este punto.</p>'; return; }
    // Horas disponibles: todas las de los modelos elegidos; la elegida es la más cercana a tSel (o la próxima hora)
    const horas = [...new Set(ms.flatMap(m => PERF[m].sitios[sitio].map(p => Date.parse(p.valida))))].sort((a, b) => a - b);
    const obj = tSel ?? Date.now();
    let th = horas.reduce((b, t) => Math.abs(t - obj) < Math.abs(b - obj) ? t : b, horas[0]);
    tSel = th;
    const P = Object.fromEntries(ms.map(m => [m, plazoCercano(PERF[m].sitios[sitio], th)]).filter(x => x[1]));
    const k = horas.indexOf(th);
    cont.innerHTML = `<h3>Perfil vertical <span>${escH(S.nombre)}</span></h3>
      <div class="sp-hora"><button type="button" class="sp-paso" data-d="-1" aria-label="Hora anterior" ${k <= 0 ? 'disabled' : ''}>‹</button>
      <input type="range" min="0" max="${horas.length - 1}" value="${k}" aria-label="Hora válida"><b>${escH(hCL(th))}</b>
      <button type="button" class="sp-paso" data-d="1" aria-label="Hora siguiente" ${k >= horas.length - 1 ? 'disabled' : ''}>›</button></div>
      <div class="sp-perf-g"><figure class="sp-fig sp-skewt"><figcaption>Skew-T log-p <span>(temperatura continua, punto de rocío discontinuo${Object.keys(P).length === 1 ? '; parcela de superficie en blanco' : ''})</span></figcaption><div class="sp-svg"></div></figure>
      <figure class="sp-fig sp-hodo"><figcaption>Hodógrafa 0–6 km <span>(kt; × movimiento de Bunkers izquierdo)</span></figcaption><div class="sp-svg"></div></figure></div>
      ${tablaInd(P)}
      <p class="sp-nota">Cada modelo en su punto de mar más cercano (distancia en la tabla), al plazo más próximo a la hora elegida. Los niveles son los de presión de cada modelo: IFS publica solo 10, por eso su perfil es más grueso. Toca un gráfico de las series para saltar a esa hora.</p>`;
    const rango = cont.querySelector('input[type=range]');
    rango.oninput = () => { tSel = horas[+rango.value]; perfil(); };
    cont.querySelectorAll('.sp-paso').forEach(b => b.onclick = () => { tSel = horas[Math.min(horas.length - 1, Math.max(0, k + +b.dataset.d))]; perfil(); });
    skewt(cont.querySelector('.sp-skewt .sp-svg'), P);
    hodo(cont.querySelector('.sp-hodo .sp-svg'), P);
  }
  function tablaInd(P) {
    const f = (v, d, u = '') => v == null ? 's/d' : nf(v, d) + (u ? ' ' + u : '');
    const fil = Object.entries(P).map(([m, p]) => { const I = p.ind || {};
      return `<tr><th><i style="background:${MOD[m].c}"></i>${MOD[m].n}</th><td>${f(I.mlcape, 0)}</td><td>${f(I.mlcin, 0)}</td><td>${f(I.mllcl, 0)}</td><td>${f(I.srh500, 0)}</td><td>${f(I.bwd06_kt, 0)}</td><td>${f(I.shr01_kt, 0)}</td><td>${f(I.lr01, 1)}</td><td>${f(I.nst, 2)}</td><td>${f(I.stp, 2)}</td><td>${f(p.dist_km, 1)} km<small>${escH(hCL(Date.parse(p.valida)))}</small></td></tr>`; }).join('');
    return `<div class="sp-tabla-x"><table class="sp-res"><thead><tr><th>Modelo</th><th>MLCAPE<br>J/kg</th><th>CIN<br>J/kg</th><th>LCL<br>m</th><th>SRH 0–500<br>m²/s²</th><th>Cizalle 0–6<br>kt</th><th>Cizalle 0–1<br>kt</th><th>Gradiente 0–1<br>°C/km</th><th>NST</th><th>STP</th><th>Punto</th></tr></thead><tbody>${fil}</tbody></table></div>`;
  }
  function skewt(box, P) {
    const W = Math.max(300, Math.min(box.clientWidth || 420, 560)), H = Math.round(W * 1.05), L = 34, R = 46, T = 8, B = 22;
    const pb = 1050, pt = 200, lp = Math.log, w = W - L - R, h = H - T - B;
    const Y = p => T + (lp(p) - lp(pt)) / (lp(pb) - lp(pt)) * h;   // 200 hPa arriba, 1050 hPa abajo
    const X = (tc, p) => L + (tc + 35) / 75 * w + (T + h - Y(p)) * 0.85;
    let g = `<defs><clipPath id="spClip"><rect x="${L}" y="${T}" width="${w}" height="${h}"/></clipPath></defs><g clip-path="url(#spClip)">`;
    for (let tc = -100; tc <= 50; tc += 10) g += `<line x1="${X(tc, pb)}" y1="${Y(pb)}" x2="${X(tc, pt)}" y2="${Y(pt)}" class="${tc === 0 ? 'sp-cero' : 'sp-gr'}"/>`;
    for (let th = -30; th <= 170; th += 10) { const pts = []; for (let p = pb; p >= pt; p -= 25) pts.push(X((th + 273.15) * (p / 1000) ** RDCP - 273.15, p).toFixed(1) + ',' + Y(p).toFixed(1)); g += `<polyline points="${pts.join(' ')}" class="sp-seca"/>`; }
    for (let t0 = -8; t0 <= 32; t0 += 4) g += `<polyline points="${moist(t0, 1000, pt, -20).map(([p, t]) => X(t, p).toFixed(1) + ',' + Y(p).toFixed(1)).join(' ')}" class="sp-hum"/>`;
    const solo = Object.keys(P).length === 1;
    for (const [m, pf] of Object.entries(P)) {
      const c = MOD[m].c, niv = [pf.sup, ...pf.niv].filter(r => r[0] != null && r[0] >= pt);
      const linea = (j, dash) => `<polyline fill="none" stroke="${c}" stroke-width="${dash ? 1.8 : 2.2}" ${dash ? 'stroke-dasharray="5 3"' : ''} points="${niv.filter(r => r[j] != null).map(r => X(r[j], r[0]).toFixed(1) + ',' + Y(r[0]).toFixed(1)).join(' ')}"/>`;
      g += linea(2, false) + linea(3, true);
      if (solo) { const pa = parcela(pf.sup); if (pa) g += `<polyline fill="none" stroke="#e8f1fa" stroke-width="1.3" stroke-dasharray="2 3" points="${pa.pts.filter(r => r[0] >= pt).map(([p, t]) => X(t, p).toFixed(1) + ',' + Y(p).toFixed(1)).join(' ')}"/><text x="${L + 4}" y="${Y(pa.lcl) + 3}" class="sp-tx">LCL ${nf(pa.lcl, 0)} hPa</text><line x1="${L}" x2="${L + 3 + 0}" y1="${Y(pa.lcl)}" y2="${Y(pa.lcl)}" stroke="#e8f1fa"/>`; }
    }
    g += '</g>';
    [1000, 925, 850, 700, 500, 400, 300, 250, 200].forEach(p => { g += `<line x1="${L}" x2="${L + w}" y1="${Y(p)}" y2="${Y(p)}" class="sp-gd"/><text x="${L - 4}" y="${Y(p) + 3.5}" class="sp-ty" text-anchor="end">${p}</text>`; });
    for (let tc = -30; tc <= 40; tc += 10) { const x = X(tc, pb); if (x > L && x < L + w) g += `<text x="${x}" y="${H - 7}" class="sp-tx" text-anchor="middle">${tc}°</text>`; }
    // Barbas de viento a la derecha, un poco desplazadas por modelo
    const ms = Object.keys(P);
    ms.forEach((m, i) => {
      const pf = P[m], x = L + w + 10 + i * (R - 14) / Math.max(1, ms.length - 1 || 1) * (ms.length > 1 ? 1 : 0);
      let ult = -99; [pf.sup, ...pf.niv].forEach(r => { if (r[0] == null || r[0] < pt) return; const y = Y(r[0]); if (Math.abs(y - ult) < 14) return; ult = y; g += barba(x, y, r[4], r[5], MOD[m].c); });
    });
    g += `<rect x="${L}" y="${T}" width="${w}" height="${h}" fill="none" stroke="#2c5277"/>`;
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Diagrama Skew-T log-p por modelo">${g}</svg>`;
  }
  function hodo(box, P) {
    const W = Math.max(240, Math.min(box.clientWidth || 300, 380)), H = W, c0 = W / 2;
    let mx = 20;
    Object.values(P).forEach(pf => [pf.sup, ...pf.niv].forEach(r => { if (r[1] != null && r[1] <= 6500) mx = Math.max(mx, Math.abs(r[4] || 0), Math.abs(r[5] || 0)); }));
    mx = Math.ceil((mx + 4) / 10) * 10; const s = (W / 2 - 14) / mx;
    let g = '';
    for (let r = 10; r <= mx; r += 10) g += `<circle cx="${c0}" cy="${c0}" r="${r * s}" class="sp-gr" fill="none"/><text x="${c0 + r * s * 0.707 + 2}" y="${c0 - r * s * 0.707 - 2}" class="sp-tx">${r}</text>`;
    g += `<line x1="0" x2="${W}" y1="${c0}" y2="${c0}" class="sp-gd"/><line y1="0" y2="${H}" x1="${c0}" x2="${c0}" class="sp-gd"/>`;
    for (const [m, pf] of Object.entries(P)) {
      const c = MOD[m].c, pts = [pf.sup, ...pf.niv].filter(r => r[1] != null && r[1] <= 6000 && r[4] != null);
      // 6 km interpolados al final para que todas las curvas terminen igual
      const sig = pf.niv.find(r => r[1] > 6000), ant = pts[pts.length - 1];
      if (sig && ant && ant[1] < 6000) { const f = (6000 - ant[1]) / (sig[1] - ant[1]); pts.push([null, 6000, null, null, ant[4] + f * (sig[4] - ant[4]), ant[5] + f * (sig[5] - ant[5])]); }
      g += `<polyline fill="none" stroke="${c}" stroke-width="2.2" stroke-linejoin="round" points="${pts.map(r => (c0 + r[4] * s).toFixed(1) + ',' + (c0 - r[5] * s).toFixed(1)).join(' ')}"/>`;
      pts.forEach(r => { if (r[1] === 0) g += `<circle cx="${c0 + r[4] * s}" cy="${c0 - r[5] * s}" r="3.5" fill="${c}"/>`; });
      [1000, 3000].forEach(z => { const a = pts.findIndex(r => r[1] >= z); if (a > 0) { const p0 = pts[a - 1], p1 = pts[a], f = (z - p0[1]) / (p1[1] - p0[1]); const x = c0 + (p0[4] + f * (p1[4] - p0[4])) * s, y = c0 - (p0[5] + f * (p1[5] - p0[5])) * s; g += `<circle cx="${x}" cy="${y}" r="2.5" fill="#06121f" stroke="${c}" stroke-width="1.5"/><text x="${x + 4}" y="${y - 3}" class="sp-tx">${z / 1000}</text>`; } });
      const I = pf.ind || {};
      if (I.bk_u != null && I.bk_v != null) { const x = c0 + I.bk_u * s, y = c0 - I.bk_v * s; g += `<path d="M${x - 4} ${y - 4}L${x + 4} ${y + 4}M${x - 4} ${y + 4}L${x + 4} ${y - 4}" stroke="${c}" stroke-width="2"/>`; }
    }
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Hodógrafa 0 a 6 km por modelo">${g}</svg>`;
  }

  window.iniciarSeries = () => { if (!D) iniciar(); else graficos(); };
})();
