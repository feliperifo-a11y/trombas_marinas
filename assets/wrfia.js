/* WRF + IA en la página de trombas: el mismo panel que meteoia.cl/wrfia.html, acotado a
   las bahías del área de esta página (de Quintero a Corral).

   No duplica datos: los lee de meteoia.cl, igual que la pestaña de Pronósticos. El
   meteograma tampoco se copia, se carga desde allá y se le fija la raíz con
   Meteograma.base, para que no haya dos versiones del mismo dibujo. */
(function () {
  'use strict';

  var BASE = 'https://meteoia.cl/';
  // Bahías de las zonas III a VI, de norte a sur. El producto WRF + IA cubre además
  // Arica, Iquique, Caldera y Puerto Natales, que quedan fuera del área de esta página.
  var AREA = ['quintero', 'valparaiso', 'constitucion', 'talcahuano', 'lirquen',
              'coronel', 'lota', 'lebu', 'corral'];

  var BOR = null, OFI = {}, VER = null, SEL = null, cargando = false, reloj = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function nf(v, d) {
    return (v == null || isNaN(v)) ? '–' : Number(v).toFixed(d || 0).replace('.', ',');
  }
  function fechaLarga(f) {
    var d = new Date(f + 'T12:00:00');
    return d.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function fechaCorta(f) {
    return new Date(f + 'T12:00:00').toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
  }
  async function leer(ruta) {
    var r = await fetch(BASE + ruta + '?t=' + Math.floor(Date.now() / 6e5));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  /* --- tarjeta de acierto -------------------------------------------------- */
  function celdaAc(clase, nombre, a) {
    return '<div class="' + clase + '"><b>' + (a && a.n ? nf(a.puntaje) + ' %' : '–') +
      '</b><span>' + nombre + (a && a.n ? ' · ' + a.n + ' d' : '') + '</span></div>';
  }
  function sgn(x) { return (x > 0 ? '+' : x < 0 ? '−' : '') + nf(Math.abs(x)); }
  function textoDif(d, contra) {
    if (!d || !(d.n >= 2) || d.media == null) return '';
    if (d.pocos || !d.ic95) {
      return '<li>WRF + IA frente a ' + contra + ': ' + sgn(d.media) + ' puntos en ' + d.n +
        ' días. <b>No concluyente</b>: hacen falta al menos 10 días en común.</li>';
    }
    return '<li>WRF + IA frente a ' + contra + ': ' + sgn(d.media) + ' puntos en ' + d.n +
      ' días (intervalo de confianza del 95 %: ' + sgn(d.ic95[0]) + ' a ' + sgn(d.ic95[1]) + '). ' +
      (d.concluyente ? '<b>Concluyente</b>.' : 'No concluyente: el intervalo cruza el cero.') + '</li>';
  }
  function tarjetaAcierto(r, ult, sinOficial, sinArchivo) {
    var t = r.comun || {};
    var det = function (k) {
      return (t[k + '_det'] && t[k + '_det'].n) ? t[k + '_det'] : (t.n ? { n: t.n, puntaje: t[k] } : null);
    };
    var serie = function (nom, a) { return a && a.n ? nom + ' ' + nf(a.puntaje) + ' % (' + a.n + ' d)' : nom + ' sin días'; };
    var rango = t.desde ? ' (del ' + esc(fechaCorta(t.desde)) + ' al ' + esc(fechaCorta(t.hasta)) + ')' : '';
    return '<div class="card"><h3>Acierto contra lo observado</h3>' +
      (t.n ? '<p class="comun">✓ Mismos ' + t.n + ' días para los tres pronósticos' + rango + '</p>'
        : sinOficial ? '<p class="comun no">Sin boletín oficial para esta bahía: el borrador se compara con el WRF MIA y con la estación de capitanía, no con un especialista.</p>'
        : sinArchivo ? '<p class="comun no">Bahía recién incorporada: el boletín del especialista se empieza a archivar desde hoy, así que la comparación tarda unos días en tener sentido.</p>'
        : '<p class="comun no">Todavía no hay días con las tres fuentes evaluadas.</p>') +
      '<div class="ac">' + celdaAc('ia', 'WRF + IA', det('borr')) + celdaAc('of', 'Especialista', det('prof')) +
      celdaAc('wrf', 'WRF MIA', det('mia')) + '</div>' +
      (t.n ? '<ul class="difs">' + textoDif(t.dif_ia_modelo, 'WRF MIA') + textoDif(t.dif_ia_prof, 'especialista') + '</ul>' : '') +
      (t.n && t.n < 15 ? '<p class="nota">Pocos días en común todavía: WRF MIA se evalúa desde que se publica en el sitio (diciembre de 2026).</p>' : '') +
      '<p class="nota">Promedio en esos días con la estación de capitanía de puerto (pauta O.P.I. N° 1104: dirección, intensidad y temperatura máxima, 08:00–20:00), con los pronósticos emitidos el día anterior. Es desempeño histórico, no la probabilidad de acierto del pronóstico de hoy.' +
      (ult ? ' Último día evaluado (' + esc(fechaLarga(ult.fecha)) + '): WRF + IA ' + nf(ult.borr.pauta.puntaje) + ' %' +
        (ult.prof && ult.prof.pauta ? ', especialista ' + nf(ult.prof.pauta.puntaje) + ' %' : '') +
        (ult.mia && ult.mia.pauta ? ', WRF MIA ' + nf(ult.mia.pauta.puntaje) + ' %' : '') + '.' : '') + '</p>' +
      '<details class="serie"><summary>Series completas (días distintos, no comparables entre sí)</summary><p>' +
      serie('WRF + IA', r.borr) + ' · ' + serie('Especialista', r.prof) + ' · ' + serie('WRF MIA', r.mia) + '</p></details></div>';
  }

  var COMO = '<details class="card como" id="iaComo"><summary>¿Cómo mejora la IA el pronóstico del WRF?</summary><ol>' +
    '<li><b>El punto de partida es el WRF propio.</b> El WRF 4.8.1 que corre el equipo local entrega cada mañana la serie horaria de cada bahía, y la IA la redacta como pronóstico por día. Como todo modelo puede tener errores que se repiten en cada lugar; por eso se verifica contra las estaciones.</li>' +
    '<li><b>La IA recibe lo que usaría un pronosticador:</b> el pronóstico WRF de la bahía, el oleaje del WW3 en el punto de mar más cercano y boletines anteriores del especialista para esa misma bahía, con lo que decían los modelos cuando se escribieron y lo que midió después la estación de capitanía de puerto. También recibe el acierto y el sesgo recientes.</li>' +
    '<li><b>Redacta como lo haría el especialista:</b> su orden, sus términos y su escala de estado del mar, corrigiendo los errores que muestran los ejemplos y la verificación. No agrega fenómenos que las entradas no respalden.</li>' +
    '<li><b>Todos los días se verifica contra lo observado,</b> con la pauta O.P.I. N° 1104 y en las mismas fechas para las tres fuentes.</li>' +
    '</ol><p class="nota">Producto experimental de apoyo al pronosticador: no reemplaza el pronóstico oficial. La página completa, con mapa y todas las bahías del país, está en <a href="https://meteoia.cl/wrfia.html" target="_blank" rel="noopener">meteoia.cl ↗</a>.</p></details>';

  var LEYENDA = '<div class="mg-ley">' +
    '<b><i style="background:#ffb46b"></i>Temperatura</b>' +
    '<b><i style="background:#dbe8f5"></i>Nubosidad alta, media y baja</b>' +
    '<b><i style="background:#4aa3ff"></i>Precipitación (mm/h)</b>' +
    '<b><i style="background:#2f8cff"></i>Viento (kt)</b>' +
    '<b><i style="background:#7fd0ff"></i>Racha (kt)</b>' +
    '<b><i style="background:#030c16;border:1px solid #355a80"></i>Noche</b></div>';

  /* --- meteograma: se carga desde meteoia, no se copia ---------------------- */
  var modulo = null;
  function cargarMeteograma() {
    if (!modulo) {
      modulo = new Promise(function (ok) {
        if (window.Meteograma) return ok(window.Meteograma);
        var s = document.createElement('script');
        s.src = BASE + 'assets/meteograma.js';
        s.onload = function () { if (window.Meteograma) window.Meteograma.base = BASE; ok(window.Meteograma || null); };
        s.onerror = function () { ok(null); };
        document.head.appendChild(s);
      });
    }
    return modulo;
  }
  async function pintarMeteograma(b) {
    var M = await cargarMeteograma();
    if (!M) return;
    M.base = BASE;
    var cod = b.codigo, d = null;
    try { d = await M.cargar(b.nombre); } catch (e) { d = null; }
    if (cod !== SEL) return;
    var card = document.getElementById('iaMg'), cuerpo = document.getElementById('iaMgCuerpo');
    if (!card || !cuerpo) return;
    if (!d) { card.hidden = true; return; }
    cuerpo.innerHTML = M.dibujar(d, Date.now()) + LEYENDA + '<div class="mg-pie">' + M.pie(d) + '</div>';
    card.hidden = false;
  }

  /* --- panel ---------------------------------------------------------------- */
  function promedio(cod) {
    var id = ((VER && VER.bahias) || []).find(function (x) { return x.prof === cod; });
    return (id && VER.resumen && VER.resumen[id.id]) || {};
  }
  function pintar() {
    var cuerpo = document.getElementById('iaCuerpo');
    if (!cuerpo) return;
    if (!BOR) { cuerpo.innerHTML = '<p class="ra-intro">Cargando el pronóstico…</p>'; return; }
    if (!BOR.bahias.length) {
      cuerpo.innerHTML = '<p class="ra-intro">Todavía no hay pronósticos WRF + IA para las bahías de esta zona. ' +
        'Se generan una vez al día con la corrida 00Z del WRF propio.</p>';
      return;
    }
    var b = BOR.bahias.find(function (x) { return x.codigo === SEL; }) || BOR.bahias[0];
    var tabs = '<div class="ia-tabs" role="tablist" aria-label="Elegir bahía">' + BOR.bahias.map(function (x) {
      return '<button type="button" role="tab" data-c="' + esc(x.codigo) + '" aria-selected="' +
        (x.codigo === b.codigo) + '">' + esc(x.nombre) + '</button>';
    }).join('') + '</div>';

    var r = promedio(b.codigo);
    var ficha = ((VER && VER.bahias) || []).find(function (x) { return x.prof === b.codigo; });
    var ult = VER && (VER.dias || []).find(function (x) {
      return ficha && x.bahia === ficha.id && x.borr && x.borr.pauta;
    });
    var sinOficial = ficha ? ficha.boletin_oficial === false : false;
    var sinArchivo = !!ficha && ficha.boletin_oficial !== false && !ficha.boletines_archivados;

    var o = OFI[b.codigo], oDeHoy = o && String(o.emitido || '').slice(0, 10) === BOR.fecha_base;
    var pref = function (x) { return x.situacion && String(x.texto || '').indexOf(x.situacion) !== 0 ? x.situacion + ', ' : ''; };
    var conT = function (x) {
      return (x.tmin != null || x.tmax != null)
        ? ' · T ' + (x.tmin == null ? '–' : x.tmin) + '/' + (x.tmax == null ? '–' : x.tmax) + ' °C' : '';
    };
    var periodo = function (p) {
      var op = oDeHoy ? (o.periodos || []).find(function (q) {
        var tipo = String(q.horario || '').indexOf('20:00') === 0 ? 'noche' : (q.horario ? 'dia' : q.tipo);
        return q.fecha === p.fecha && tipo === p.tipo;
      }) : null;
      var vacio = sinOficial ? 'la Armada no emite boletín para esta bahía'
        : oDeHoy ? 'sin este período' : 'se publica a las 16:00';
      return '<div class="per"><h4>' + esc(fechaLarga(p.fecha)) + ' · ' +
        (p.tipo === 'noche' ? 'noche 20:00–08:00' : 'día 08:00–20:00') + '</h4>' +
        '<div class="f"><span class="et ia">WRF + IA</span><p>' + esc(pref(p) + p.texto + conT(p)) + '</p></div>' +
        '<div class="f"><span class="et of">Boletín oficial</span><p>' +
        (op ? esc(pref(op) + (op.texto || '') + conT(op)) : '<span class="vac">' + vacio + '</span>') + '</p></div></div>';
    };

    var abierto = (document.getElementById('iaComo') || {}).open;
    cuerpo.innerHTML = tabs + COMO + tarjetaAcierto(r, ult, sinOficial, sinArchivo) +
      '<div class="card"><h3>Pronóstico de bahía · ' + esc(b.nombre) + '</h3>' +
      (b.periodos || []).map(periodo).join('') + '</div>' +
      '<div class="card" id="iaMg" hidden><h3>Meteograma del WRF · ' + esc(b.nombre) + '</h3>' +
      '<div id="iaMgCuerpo"><p class="mg-carga">Cargando la serie horaria…</p></div></div>' +
      (b.nota ? '<div class="card"><h3>Criterio aplicado por la IA</h3><p class="nota ink">' + esc(b.nota) + '</p></div>' : '') +
      '<p class="pie">Redactado con Claude (Anthropic) a partir del WRF, el oleaje WW3 y los boletines archivados del especialista. ' +
      'Datos de <a href="https://meteoia.cl/wrfia.html" target="_blank" rel="noopener">meteoia.cl ↗</a>.</p>';
    if (abierto) document.getElementById('iaComo').open = true;
    cuerpo.querySelectorAll('.ia-tabs button').forEach(function (x) {
      x.onclick = function () { SEL = x.dataset.c; pintar(); };
    });
    SEL = b.codigo;
    pintarMeteograma(b);
  }

  async function cargar() {
    if (cargando) return;
    cargando = true;
    try {
      var res = await Promise.all([
        leer('data/borradores.json').catch(function () { return null; }),
        leer('data/pronosticos.json').catch(function () { return null; }),
        leer('data/evaluacion/resumen.json').catch(function () { return null; })
      ]);
      var bor = res[0], ofi = res[1];
      VER = res[2];
      OFI = {};
      if (ofi) (ofi.items || []).forEach(function (x) { OFI[x.codigo] = x; });
      if (!bor || !(bor.bahias || []).length) {
        BOR = { bahias: [], fecha_base: null };
      } else {
        // solo las bahías del área, en orden de norte a sur
        var dentro = bor.bahias.filter(function (x) { return AREA.indexOf(x.codigo) >= 0; });
        dentro.sort(function (a, c) { return AREA.indexOf(a.codigo) - AREA.indexOf(c.codigo); });
        BOR = { bahias: dentro, fecha_base: bor.fecha_base, wrf_inicializacion: bor.wrf_inicializacion };
      }
      if (!SEL || !BOR.bahias.some(function (x) { return x.codigo === SEL; })) {
        SEL = (BOR.bahias.find(function (x) { return x.codigo === 'talcahuano'; }) || BOR.bahias[0] || {}).codigo || null;
      }
      var sub = document.getElementById('iaSub');
      if (sub) {
        sub.textContent = BOR.bahias.length
          ? BOR.bahias.length + ' bahías · WRF ' + String(BOR.wrf_inicializacion || '–')
              .replace(/^(\d{4})-(\d\d)-(\d\d)T(\d\d).*$/, '$3/$2 $4 UTC')
          : '';
      }
    } catch (e) {
      BOR = BOR || { bahias: [], fecha_base: null };
    } finally {
      cargando = false;
    }
    pintar();
  }

  window.iniciarWRFIA = function () {
    pintar();
    if (!BOR) cargar();
    if (!reloj) reloj = setInterval(cargar, 20 * 60 * 1000);
  };
})();
