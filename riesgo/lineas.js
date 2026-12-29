/* Selector de línea (Centros comerciales · Puertos · Marejadas): muestra solo las líneas del usuario y
   apunta al editor o a la vista cliente según su perfil. Lo usan todas las páginas de la plataforma. */
(async () => {
  try {
    const r = await fetch("api/sesion", { cache: "no-store", credentials: "same-origin" });
    if (!r.ok) return;
    const s = await r.json(), lin = s.lineas || ["riesgo"], ed = s.rol === "editor" || s.rol === "admin";
    const nav = document.getElementById("linea"); if (!nav) return;
    const destino = { riesgo: ed ? "editor" : "./", puertos: ed ? "puertos-editor" : "puertos", marejadas: "marejadas" };
    nav.querySelectorAll("a[data-l]").forEach(a => { const l = a.dataset.l; if (!lin.includes(l)) a.remove(); else a.href = destino[l]; });
    if (nav.querySelectorAll("a").length >= 2) { nav.classList.remove("hidden"); const b = document.getElementById("brand2"); if (b) b.classList.add("hidden"); }
  } catch (e) {}
})();
