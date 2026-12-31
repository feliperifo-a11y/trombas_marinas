/* Selector de línea (Centros comerciales · Puertos · Marejadas · Viento): muestra solo las líneas del usuario y
   apunta al editor o a la vista cliente según su perfil. Lo usan todas las páginas de la plataforma. */
(async () => {
  try {
    const r = await fetch("api/sesion", { cache: "no-store", credentials: "same-origin" });
    if (!r.ok) return;
    const s = await r.json(), lin = s.lineas || ["riesgo"], ed = s.rol === "editor" || s.rol === "admin";
    if (s.rol === "cliente" && Array.isArray(s.pver) && s.pver.length < 8) document.querySelectorAll("[data-plan]").forEach(a => a.remove());   // cliente con vista parcial de Puertos
    const nav = document.getElementById("linea"); if (!nav) return;
    const destino = { riesgo: ed ? "editor" : "./", puertos: ed ? "puertos-editor" : "puertos", marejadas: "marejadas", viento: "viento" };
    nav.querySelectorAll("a[data-l]").forEach(a => { const l = a.dataset.l; if (!lin.includes(l)) a.remove(); else a.href = destino[l]; });
    if (nav.querySelectorAll("a").length >= 2) { nav.classList.remove("hidden"); }
  } catch (e) {}
})();
