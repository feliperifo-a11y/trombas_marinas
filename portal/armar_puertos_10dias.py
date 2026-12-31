#!/usr/bin/env python3
"""Arma riesgo/puertos-10dias.html: copia completa (10 días) de la página Puertos de meteoia.cl para MeteoIA Pro.

Uso: python3 portal/armar_puertos_10dias.py RUTA_A_meteo_naval
La plantilla vive en meteo_naval/build/plantilla_minera.html; al cambiarla allá, se vuelve a correr este script.
"""
import sys
from pathlib import Path
O = Path(sys.argv[1]); R = Path(__file__).resolve().parent.parent
s = (O / "build/plantilla_minera.html").read_text(encoding="utf-8")
def r(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)
r("<style>/*LEAFLET_CSS*/</style>", '<link rel="stylesheet" href="assets/leaflet.css">')
r("<script>/*LEAFLET_JS*/</script>", '<script src="assets/leaflet.js"></script>')
r("/*DATA*/", "const LAND = " + (O / "data/geo/land.json").read_text(encoding="utf-8").strip() + ";")
r("const COMPLETO = false,", "const COMPLETO = true,")
s = s.replace("app/logo-meteoia.png", "assets/logo-meteoia.png")
r('<a class="marca" href="dashboard.html" title="Volver a Laboratorio MeteoIA">', '<a class="marca" href="puertos" title="Volver a Puertos">')
r('<a class="btn" href="dashboard.html">← Laboratorio MeteoIA</a>', '<a class="btn" id="volver" href="puertos">← Puertos</a>')
r("const CLIENTE = 'Puerto';", "const CLIENTE = 'Puertos: tabla y gráficos a 10 días';")
r("try { return d && d.puertos.join() === PUERTOS.map(p => p.id).join() ? { hora: Date.parse(d.actualizado), p: armar(d.viento, d.olas, d.nivel), copia: true } : null; }",
  "try { const k = PUERTOS.map(p => d.puertos.indexOf(p.id)), de = x => x && k.map(i => x[i]); return !k.includes(-1) ? { hora: Date.parse(d.actualizado), p: armar(de(d.viento), de(d.olas), de(d.nivel)), copia: true } : null; }")
i = s.index("zona('t'); cargar(); cargarOficial();"); j = s.index("\n", i); inicio = s[i:j]
s = s[:i] + """// MeteoIA Pro: solo con sesión, y solo los terminales que tiene asignados el cliente
(async () => {
  try {
    const r = await fetch('api/sesion', { cache: 'no-store' }); if (r.status === 401) return location.replace('login');
    const x = await r.json(), ed = x.rol === 'editor' || x.rol === 'admin'; $('volver').href = document.querySelector('.marca').href = ed ? 'puertos-editor' : 'puertos';
    if (!ed && x.puertos && x.puertos.length) {
      for (let k = PUERTOS.length - 1; k >= 0; k--) if (!x.puertos.includes(PUERTOS[k].id)) { document.querySelector(`#zonas [data-z=${PUERTOS[k].id}]`).remove(); PUERTOS.splice(k, 1); }
      for (const p of PUERTOS) if (p.mismo && !PUERTOS.some(y => y.id === p.mismo)) delete p.mismo;
      document.querySelector('#zonas [data-z=t]').textContent = 'Todos';
      if (!PUERTOS.some(p => p.id === SEL)) SEL = PUERTOS[0].id;
      try { localStorage.removeItem('minera_datos3'); } catch (e) {}
    }
  } catch (e) { $('banErr').hidden = false; $('banErr').textContent = 'No se pudo comprobar la sesión. Recargue la página.'; return; }
  """ + inicio + "\n})();" + s[j:]
if "noindex" not in s: s = s.replace("</head>", '<meta name="robots" content="noindex,nofollow">\n</head>', 1)
(R / "riesgo/puertos-10dias.html").write_text(s, encoding="utf-8")
print("puertos-10dias.html:", len(s) // 1024, "KB")
