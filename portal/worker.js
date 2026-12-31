/* Portal del pronóstico de riesgo meteorológico (Cloudflare Worker).
   - Sirve las páginas solo a usuarios con sesión (número de usuario + clave).
   - Guarda usuarios, sesiones, emisiones y registro de accesos en Workers KV (binding RIESGO).
   - Administrador inicial: secretos ADMIN_USUARIO y ADMIN_CLAVE (no se guardan en KV).
   Roles: "cliente" (ve emisiones y descarga), "editor" (además emite), "admin" (además administra usuarios). */

const SESION_H = 12;                 // duración de la sesión
const MAX_FALLOS = 5, BLOQUEO_MIN = 15;
const ITER = 10000;                  // PBKDF2-SHA256 (límite de CPU del plan gratuito)
const PUBLICOS = new Set(["/login", "/login.html", "/riesgo.css", "/assets/logo-meteoia.png", "/robots.txt"]);
const COOKIE = "riesgo_sesion";

export default {
  async scheduled(event, env, ctx) {      // cada 3 horas: observaciones METAR para la verificación
    ctx.waitUntil(actualizarObs(env, 30));
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p.startsWith("/api/")) return await api(req, env, url);
      if (PUBLICOS.has(p) || p.startsWith("/assets/")) return env.ASSETS.fetch(req);
      const ses = await sesion(req, env);
      if (!ses) return Response.redirect(new URL("/login", url).toString(), 302);
      const lin = ses.lineas || ["riesgo"], esEd = ["editor", "admin"].includes(ses.rol);
      const esPuertos = /^\/puertos(-editor|-10dias)?(\.html)?$/.test(p) || p === "/puertos.js" || p === "/puertos.css";
      const paginaRiesgo = ["/", "/index.html", "/editor", "/editor.html"].includes(p);
      if (esPuertos && !lin.includes("puertos")) return Response.redirect(new URL("/", url).toString(), 302);
      if (/^\/marejadas(\.html|\.js|\.css)?$/.test(p) && !lin.includes("marejadas")) return Response.redirect(new URL("/", url).toString(), 302);
      if (/^\/viento(\.html|\.js|\.css)?$/.test(p) && !lin.includes("viento")) return Response.redirect(new URL("/", url).toString(), 302);
      if (paginaRiesgo && !lin.includes("riesgo")) return Response.redirect(new URL(lin.includes("puertos") ? "/puertos" : lin.includes("marejadas") ? "/marejadas" : lin.includes("viento") ? "/viento" : "/login", url).toString(), 302);
      if ((p === "/editor.html" || p === "/editor") && !esEd) return Response.redirect(new URL("/", url).toString(), 302);
      if ((p === "/puertos-editor.html" || p === "/puertos-editor") && !esEd) return Response.redirect(new URL("/puertos", url).toString(), 302);
      // Tabla y gráficos a 10 días: solo quien ve la línea Puertos completa
      if (/^\/puertos-10dias(\.html)?$/.test(p) && !puertosCompleto(ses)) return Response.redirect(new URL("/puertos", url).toString(), 302);
      if (p.startsWith("/data/")) return await datosPuertos(env, ses, p.slice(6));
      const r = await env.ASSETS.fetch(req);
      const h = new Headers(r.headers); h.set("Cache-Control", "no-store");
      return new Response(r.body, { status: r.status, headers: h });
    } catch (e) {
      return json({ error: "Error interno: " + (e && e.message || e) }, 500);
    }
  }
};

/* ---------------- utilidades ---------------- */
function json(o, status = 200, extra = {}) {
  return new Response(JSON.stringify(o), { status, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, extra) });
}
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
function nuevaSal() { return b64(crypto.getRandomValues(new Uint8Array(16))); }
function rnd(n) { return b64(crypto.getRandomValues(new Uint8Array(n))).replace(/[+/=]/g, "").slice(0, n); }
async function hashClave(clave, saltB64, iter = ITER) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(clave), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: unb64(saltB64), iterations: iter, hash: "SHA-256" }, k, 256);
  return b64(bits);
}
function igual(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
function cookieDe(req) { const m = (req.headers.get("Cookie") || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([^;]+)")); return m ? m[1] : null; }
function ip(req) { return req.headers.get("CF-Connecting-IP") || "local"; }
const INFORMES = ["pdf", "word", "excel"];
const informesDe = u => Array.isArray(u && u.informes) ? u.informes.filter(x => INFORMES.includes(x)) : INFORMES.slice();
const usuarioValido = u => /^[A-Za-z0-9._-]{2,32}$/.test(u || "");
const LINEAS = ["riesgo", "puertos", "marejadas", "viento"];
const lineasDe = u => Array.isArray(u && u.lineas) && u.lineas.filter(x => LINEAS.includes(x)).length ? u.lineas.filter(x => LINEAS.includes(x)) : ["riesgo"];
const IDS_P = ["ant", "col", "pad", "tot", "sai"];
// Qué partes de la línea Puertos ve un cliente (todas por defecto)
const PVER = ["mapa", "oficial", "tabla", "riesgo", "ventanas", "wrf", "limites", "notas"];
const pverDe = u => Array.isArray(u && u.pver) ? u.pver.filter(x => PVER.includes(x)) : PVER.slice();

async function sesion(req, env) {
  const t = cookieDe(req); if (!t) return null;
  const s = await env.RIESGO.get("sess:" + t, "json"); if (!s) return null;
  if (s.rol !== "admin") {                        // usuario dado de baja: la sesión deja de servir
    const u = await env.RIESGO.get("user:" + s.usuario, "json");
    if (!u || !u.activo) { await env.RIESGO.delete("sess:" + t); return null; }
    s.rol = u.rol; s.ciudades = u.ciudades || []; s.nombre = u.nombre || "";
    s.mapa = u.mapa !== false; s.wa = u.wa !== false; s.informes = informesDe(u);
    s.lineas = lineasDe(u); s.puertos = Array.isArray(u.puertos) ? u.puertos : []; s.pver = pverDe(u);
  } else { s.lineas = LINEAS.slice(); s.puertos = []; }
  s.token = t; return s;
}
async function registrar(env, ev) {
  const k = "log:indice";
  const l = (await env.RIESGO.get(k, "json")) || [];
  l.push(Object.assign({ t: new Date().toISOString() }, ev));
  await env.RIESGO.put(k, JSON.stringify(l.slice(-500)));
}
function filtrar(snap, ses) {
  if (!ses.ciudades || !ses.ciudades.length) return snap;
  const ok = new Set(ses.ciudades), s = Object.assign({}, snap);
  s.sites = snap.sites.filter(x => ok.has(x.id));
  s.cells = Object.fromEntries(Object.entries(snap.cells).filter(([k]) => ok.has(k)));
  return s;
}

/* ---------------- API ---------------- */
async function api(req, env, url) {
  const p = url.pathname, m = req.method;
  if (m !== "GET" && m !== "POST" && m !== "DELETE") return json({ error: "Método no permitido" }, 405);
  if (m !== "GET") {                              // protección CSRF básica: mismo origen
    const o = req.headers.get("Origin");
    if (o && o !== url.origin) return json({ error: "Origen no permitido" }, 403);
  }

  if (p === "/api/login" && m === "POST") return login(req, env);
  if (p === "/api/logout" && m === "POST") {
    const t = cookieDe(req); if (t) await env.RIESGO.delete("sess:" + t);
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
  }

  const ses = await sesion(req, env);
  if (!ses) return json({ error: "Sesión no válida o vencida" }, 401);
  const esEditor = ["editor", "admin"].includes(ses.rol), esAdmin = ses.rol === "admin";

  if (p === "/api/sesion") return json({ usuario: ses.usuario, nombre: ses.nombre, rol: ses.rol, ciudades: ses.ciudades || [], mapa: ses.rol === "cliente" ? ses.mapa !== false : true, wa: ses.rol === "cliente" ? ses.wa !== false : true, informes: ses.rol === "cliente" ? informesDe(ses) : INFORMES.slice(), lineas: ses.lineas || ["riesgo"], puertos: ses.puertos || [], pver: ses.rol === "cliente" ? pverDe(ses) : PVER.slice() });

  if (p === "/api/marejadas" && m === "GET") {
    if (!(ses.lineas || []).includes("marejadas")) return json({ error: "Su usuario no tiene acceso a la línea Marejadas" }, 403);
    const d = await enCache(env, "cache:marejadas", 15, () => meteoia(env, "marejadas_alerta.json")).catch(e => ({ d: null, error: String(e.message || e) }));
    if (!d.d) return json({ error: d.error || "sin datos" }, 502);
    const x = Object.assign({}, d.d); delete x.historial; return json(x);
  }
  if (p === "/api/viento" && m === "GET") {
    if (!(ses.lineas || []).includes("viento")) return json({ error: "Su usuario no tiene acceso a la línea Viento" }, 403);
    const d = await enCache(env, "cache:viento", 15, () => meteoia(env, "viento_alerta.json")).catch(e => ({ d: null, error: String(e.message || e) }));
    if (!d.d) return json({ error: d.error || "sin datos" }, 502);
    const x = Object.assign({}, d.d); delete x.historial; return json(x);
  }
  if (p.startsWith("/api/puertos/")) {
    if (!(ses.lineas || []).includes("puertos")) return json({ error: "Su usuario no tiene acceso a la línea Puertos" }, 403);
    return apiPuertos(req, env, url, ses, esEditor);
  }

  if (p === "/api/clave" && m === "POST") {       // cambio de la propia clave
    if (esAdmin) return json({ error: "La clave del administrador se cambia en los secretos de Cloudflare" }, 400);
    const b = await req.json(); const u = await env.RIESGO.get("user:" + ses.usuario, "json");
    if (!u || !igual(await hashClave(b.actual || "", u.salt, u.iter || ITER), u.hash)) return json({ error: "La clave actual no es correcta" }, 400);
    if ((b.nueva || "").length < 6) return json({ error: "La clave nueva debe tener al menos 6 caracteres" }, 400);
    u.salt = nuevaSal(); u.iter = ITER; u.hash = await hashClave(b.nueva, u.salt); u.modificado = new Date().toISOString();
    await env.RIESGO.put("user:" + ses.usuario, JSON.stringify(u));
    return json({ ok: true });
  }

  /* emisiones */
  if (p === "/api/emisiones" && m === "GET") {
    const idx = (await env.RIESGO.get("emis:indice", "json")) || [];
    return json(idx.slice().reverse());
  }
  if (p === "/api/emisiones/actual" && m === "GET") {
    const id = await env.RIESGO.get("emis:actual"); if (!id) return json({ error: "Todavía no hay pronósticos emitidos" }, 404);
    const snap = await env.RIESGO.get("emis:" + id, "json"); if (!snap) return json({ error: "Emisión no encontrada" }, 404);
    return json(filtrar(snap, ses));
  }
  if (p.startsWith("/api/emisiones/") && m === "GET") {
    const id = decodeURIComponent(p.slice(15)); if (!/^[0-9A-Z]{8,20}$/.test(id)) return json({ error: "Identificador no válido" }, 400);
    const snap = await env.RIESGO.get("emis:" + id, "json"); if (!snap) return json({ error: "Emisión no encontrada" }, 404);
    return json(filtrar(snap, ses));
  }
  if (p === "/api/emisiones" && m === "POST") {
    if (!esEditor) return json({ error: "Solo el equipo editor puede emitir" }, 403);
    const snap = await req.json();
    if (!snap || !Array.isArray(snap.dates) || !Array.isArray(snap.sites) || !snap.cells) return json({ error: "Emisión incompleta" }, 400);
    const now = new Date(), id = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    snap.id = id; snap.emitido = now.toISOString(); snap.por = ses.nombre || ses.usuario; snap.porUsuario = ses.usuario;
    const txt = JSON.stringify(snap); if (txt.length > 5e6) return json({ error: "Emisión demasiado grande" }, 413);
    await env.RIESGO.put("emis:" + id, txt);
    const idx = (await env.RIESGO.get("emis:indice", "json")) || [];
    idx.push({ id, fecha: snap.emision && snap.emision.fecha, hora: snap.emision && snap.emision.hora, desde: snap.dates[0], hasta: snap.dates[snap.dates.length - 1], n: snap.sites.length, por: snap.por });
    await env.RIESGO.put("emis:indice", JSON.stringify(idx.slice(-500)));
    await env.RIESGO.put("emis:actual", id);
    await registrar(env, { ev: "emision", usuario: ses.usuario, id });
    return json({ ok: true, id });
  }

  /* verificación pronóstico vs. observado (equipo editor) */
  if (p === "/api/verificacion" && m === "GET") {
    if (!esEditor) return json({ error: "Solo el equipo editor" }, 403);
    const dias = Math.min(60, Math.max(1, +(url.searchParams.get("dias") || 14)));
    return json(await verificacion(env, dias));
  }
  if (p === "/api/verificacion/actualizar" && m === "POST") {
    if (!esAdmin) return json({ error: "Solo el administrador" }, 403);
    const r = await actualizarObs(env, 168);
    await registrar(env, { ev: "obs_actualizadas", usuario: ses.usuario, sobre: `${r.metar} METAR, ${r.fechas} días` });
    return json(r);
  }

  /* condición actual: METAR y estaciones de la DMC (todos los usuarios, filtrado por sus ciudades) */
  if (p === "/api/obs/actual" && m === "GET") {
    const d = await condicionActual(env, false);
    const permitidas = ses.rol === "cliente" && Array.isArray(ses.ciudades) && ses.ciudades.length ? new Set(ses.ciudades) : null;
    const sitios = {};
    for (const [id, o] of Object.entries(d.sitios || {})) if (!permitidas || permitidas.has(id)) sitios[id] = o;
    return json({ t: d.t, sitios });
  }
  if (p === "/api/obs/estado" && m === "GET") {
    if (!esEditor) return json({ error: "Solo el equipo editor" }, 403);
    const d = await condicionActual(env, url.searchParams.get("forzar") === "1" && esAdmin);
    return json({ t: d.t, dmcConfigurada: !!(env.DMC_USUARIO && env.DMC_TOKEN), estado: d.estado || {}, sitios: d.sitios || {} });
  }

  /* administración de usuarios */
  if (p === "/api/usuarios" && m === "GET") {
    if (!esAdmin) return json({ error: "Solo el administrador" }, 403);
    const out = []; let cursor;
    do {
      const l = await env.RIESGO.list({ prefix: "user:", cursor });
      for (const k of l.keys) { const u = await env.RIESGO.get(k.name, "json"); if (u) out.push({ usuario: u.usuario, nombre: u.nombre, rol: u.rol, ciudades: u.ciudades || [], mapa: u.mapa !== false, wa: u.wa !== false, informes: informesDe(u), lineas: lineasDe(u), puertos: u.puertos || [], pver: pverDe(u), activo: u.activo, creado: u.creado, ultimo: u.ultimo || null }); }
      cursor = l.list_complete ? null : l.cursor;
    } while (cursor);
    out.sort((a, b) => a.usuario.localeCompare(b.usuario, "es", { numeric: true }));
    return json(out);
  }
  if (p === "/api/usuarios" && m === "POST") {
    if (!esAdmin) return json({ error: "Solo el administrador" }, 403);
    const b = await req.json();
    if (!usuarioValido(b.usuario)) return json({ error: "Usuario no válido: use 2 a 32 letras, números, punto, guion o guion bajo" }, 400);
    if (b.usuario === env.ADMIN_USUARIO) return json({ error: "Ese número está reservado para el administrador" }, 400);
    const k = "user:" + b.usuario, prev = await env.RIESGO.get(k, "json");
    if (!prev && !(b.clave && b.clave.length >= 6)) return json({ error: "Un usuario nuevo necesita una clave de al menos 6 caracteres" }, 400);
    if (b.clave && b.clave.length < 6) return json({ error: "La clave debe tener al menos 6 caracteres" }, 400);
    const rol = ["cliente", "editor"].includes(b.rol) ? b.rol : "cliente";
    const u = Object.assign(prev || { usuario: b.usuario, creado: new Date().toISOString() },
      { nombre: String(b.nombre || "").slice(0, 80), rol, ciudades: Array.isArray(b.ciudades) ? b.ciudades.slice(0, 100) : [], mapa: b.mapa !== false, wa: b.wa !== false, informes: informesDe(b), activo: b.activo !== false, modificado: new Date().toISOString(),
        lineas: lineasDe(b), puertos: Array.isArray(b.puertos) ? b.puertos.filter(x => IDS_P.includes(x)) : [], pver: Array.isArray(b.pver) ? pverDe(b) : (prev && Array.isArray(prev.pver) ? prev.pver : PVER.slice()) });
    if (b.clave) { u.salt = nuevaSal(); u.iter = ITER; u.hash = await hashClave(b.clave, u.salt); }
    await env.RIESGO.put(k, JSON.stringify(u));
    await registrar(env, { ev: prev ? "usuario_editado" : "usuario_creado", usuario: ses.usuario, sobre: b.usuario });
    return json({ ok: true });
  }
  if (p.startsWith("/api/usuarios/") && m === "DELETE") {
    if (!esAdmin) return json({ error: "Solo el administrador" }, 403);
    const u = decodeURIComponent(p.slice(14)); await env.RIESGO.delete("user:" + u);
    await registrar(env, { ev: "usuario_eliminado", usuario: ses.usuario, sobre: u });
    return json({ ok: true });
  }
  if (p === "/api/accesos" && m === "GET") {
    if (!esAdmin) return json({ error: "Solo el administrador" }, 403);
    const l = (await env.RIESGO.get("log:indice", "json")) || [];
    return json(l.slice().reverse().slice(0, 300));
  }
  return json({ error: "No encontrado" }, 404);
}

async function login(req, env) {
  let b; try { b = await req.json(); } catch (e) { return json({ error: "Solicitud no válida" }, 400); }
  const usuario = String(b.usuario || "").trim(), clave = String(b.clave || "");
  if (!usuarioValido(usuario) || !clave) return json({ error: "Ingrese usuario y clave" }, 400);
  const kf = "fail:" + usuario, kfi = "failip:" + ip(req);
  const f = (await env.RIESGO.get(kf, "json")) || { n: 0 }, fi = (await env.RIESGO.get(kfi, "json")) || { n: 0 };
  if (f.n >= MAX_FALLOS || fi.n >= MAX_FALLOS * 4) return json({ error: `Demasiados intentos fallidos. Espere ${BLOQUEO_MIN} minutos.` }, 429);

  let ok = false, perfil = null;
  if (env.ADMIN_USUARIO && env.ADMIN_CLAVE && usuario === env.ADMIN_USUARIO) {
    const s = "YWRtaW4tc2FsLWZpamE=";                          // comparación de hashes en tiempo constante
    ok = igual(await hashClave(clave, s, 1000), await hashClave(env.ADMIN_CLAVE, s, 1000));
    perfil = { usuario, nombre: "Administrador", rol: "admin", ciudades: [], lineas: LINEAS.slice(), puertos: [] };
  } else {
    const u = await env.RIESGO.get("user:" + usuario, "json");
    if (u && u.activo) {
      ok = igual(await hashClave(clave, u.salt, u.iter || ITER), u.hash);
      perfil = { usuario, nombre: u.nombre || "", rol: u.rol, ciudades: u.ciudades || [], mapa: u.mapa !== false, wa: u.wa !== false, informes: informesDe(u), lineas: lineasDe(u), puertos: u.puertos || [] };
      if (ok) { u.ultimo = new Date().toISOString(); await env.RIESGO.put("user:" + usuario, JSON.stringify(u)); }
    } else await hashClave(clave, "c2FsLWZhbHNh");           // mismo tiempo de respuesta si el usuario no existe
  }
  if (!ok) {
    await env.RIESGO.put(kf, JSON.stringify({ n: f.n + 1 }), { expirationTtl: BLOQUEO_MIN * 60 });
    await env.RIESGO.put(kfi, JSON.stringify({ n: fi.n + 1 }), { expirationTtl: BLOQUEO_MIN * 60 });
    await registrar(env, { ev: "fallo", usuario, ip: ip(req) });
    return json({ error: "Usuario o clave incorrectos" }, 401);
  }
  if (f.n) await env.RIESGO.delete(kf);
  const token = rnd(40);
  await env.RIESGO.put("sess:" + token, JSON.stringify(Object.assign({ creado: new Date().toISOString() }, perfil)), { expirationTtl: SESION_H * 3600 });
  await registrar(env, { ev: "ingreso", usuario, ip: ip(req) });
  return json(perfil, 200, { "Set-Cookie": `${COOKIE}=${token}; Path=/; Max-Age=${SESION_H * 3600}; HttpOnly; Secure; SameSite=Strict` });
}


/* ================= Verificación con estaciones METAR ================= */
/* Estación con METAR más cercana a cada punto (verificada con aviationweather.gov, nov-2026).
   ◐ = reporta solo parte del día. */
const ESTACIONES = {
  arica:["SCAR","Chacalluta",14], iquique:["SCDA","Diego Aracena",34], calama:["SCCF","El Loa",6],
  antofagasta:["SCFA","Cerro Moreno",23], copiapo:["SCAT","Desierto de Atacama",45], laserena:["SCSE","La Florida",6],
  santiago:["SCTB","Tobalaba ◐",9], talcahuano:["SCIE","Carriel Sur",2], losangeles:["SCGE","María Dolores ◐",10],
  barranquilla:["SKBQ","Ernesto Cortissoz",16], cartagena:["SKCG","Rafael Núñez",4], manizales:["SKMZ","La Nubia ◐",5],
  bogota:["SKBO","El Dorado",11], cali:["SKCL","Alfonso Bonilla Aragón",24], trujillo:["SPRU","Martínez de Pinillos",7],
  lima_comas:["SPJC","Jorge Chávez",10], callao_bv:["SPJC","Jorge Chávez",5], lima_surq:["SPJC","Jorge Chávez",15],
  lima_sjm:["SPJC","Jorge Chávez",20], lima_smig:["SPJC","Jorge Chávez",7], callao_cc:["SPJC","Jorge Chávez",3],
  arequipa:["SPQU","Rodríguez Ballón",7], piura:["SPUR","Concha Ibérico",3], huancayo:["SPJJ","Jauja ◐",42],
  chiclayo:["SPHI","Quiñones",2], huanuco:["SPNC","Figueroa Fernandini ◐",8], cajamarca:["SPJR","Revoredo",3],
  pucallpa:["SPCL","Abensur Rengifo",2]
};
const TZ_EST = c => c.startsWith("SC") ? "America/Santiago" : c.startsWith("SK") ? "America/Bogota" : "America/Lima";
const KT = 1.852;
function fechaLocal(epochS, tz) { return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(epochS * 1000)); }

async function actualizarObs(env, horas) {
  const ids = [...new Set(Object.values(ESTACIONES).map(e => e[0]))];
  const base = env.METAR_URL || "https://aviationweather.gov/api/data/metar";
  const r = await fetch(`${base}?ids=${ids.join(",")}&hours=${horas}&format=json`, { headers: { "User-Agent": "riesgo-meteoia/1.0 (verificacion de pronostico)" } });
  if (!r.ok) throw new Error("aviationweather.gov respondió " + r.status);
  const lista = await r.json();
  const porFecha = {};
  for (const o of lista) {
    if (!o || !o.icaoId || !o.obsTime) continue;
    const f = fechaLocal(o.obsTime, TZ_EST(o.icaoId));
    ((porFecha[f] = porFecha[f] || {})[o.icaoId] = porFecha[f][o.icaoId] || []).push(o);
  }
  let escritas = 0;
  for (const [f, est] of Object.entries(porFecha)) {
    const k = "obs:" + f, prev = (await env.RIESGO.get(k, "json")) || {};
    let cambio = false;
    for (const [icao, obs] of Object.entries(est)) {
      const a = prev[icao] || { t: [], tmax: null, tmin: null, wmax: null, gmax: null, lluvia: false, tormenta: false };
      for (const o of obs) {
        if (a.t.includes(o.obsTime)) continue;
        a.t.push(o.obsTime); cambio = true;
        if (typeof o.temp === "number") { a.tmax = a.tmax == null ? o.temp : Math.max(a.tmax, o.temp); a.tmin = a.tmin == null ? o.temp : Math.min(a.tmin, o.temp); }
        if (typeof o.wspd === "number") a.wmax = Math.max(a.wmax || 0, Math.round(o.wspd * KT));
        if (typeof o.wgst === "number") a.gmax = Math.max(a.gmax || 0, Math.round(o.wgst * KT));
        // tiempo presente: del campo decodificado o del cuerpo del METAR (sin observaciones RMK)
        const cuerpo = (o.rawOb || "").split(" RMK")[0].split(" ").slice(2).join(" ");
        const wx = ((o.wxString || "") + " " + cuerpo).split(/\s+/);
        if (wx.some(g => /^[-+]?(VC)?(SH|TS|FZ)?(RA|DZ|SN|GR|GS|PL)+$/.test(g))) a.lluvia = true;
        if (wx.some(g => /^[-+]?(VC)?TS/.test(g))) a.tormenta = true;
      }
      a.t.sort(); prev[icao] = a;
    }
    if (cambio) { await env.RIESGO.put(k, JSON.stringify(prev), { expirationTtl: 400 * 86400 }); escritas++; }
  }
  return { metar: lista.length, fechas: Object.keys(porFecha).length, escritas };
}

function nivelObs(ob, s, thr) {
  const why = []; let lv = 0;
  const up = (l, t) => { if (l > 0) why.push(t); if (l > lv) lv = l; };
  const ok = v => v != null && v !== "" && !isNaN(+v);
  const um = k => { let o = s.u && s.u[k]; if (!o && k === "gust" && ok(s.rA)) o = { A: s.rA, R: s.rR };
    return { A: o && ok(o.A) ? +o.A : thr[k].A, R: o && ok(o.R) ? +o.R : thr[k].R }; };
  const G = um("gust"), W = um("wind"), X = um("tmax"), N = um("tmin");
  const g = Math.max(ob.gmax || 0, ob.wmax || 0);
  if (thr.gust.on && (ob.gmax || ob.wmax)) up(g >= G.R ? 2 : g >= G.A ? 1 : 0, `Ráfagas ${g} km/h`);
  if (thr.wind.on && ob.wmax != null) up(ob.wmax >= W.R ? 2 : ob.wmax >= W.A ? 1 : 0, `Viento ${ob.wmax} km/h`);
  if (thr.tmax.on && ob.tmax != null) up(ob.tmax >= X.R ? 2 : ob.tmax >= X.A ? 1 : 0, `Calor ${ob.tmax} °C`);
  if (thr.tmin.on && ob.tmin != null) up(ob.tmin <= N.R ? 2 : ob.tmin <= N.A ? 1 : 0, `Frío ${ob.tmin} °C`);
  if (thr.storm.on && ob.tormenta) up(1, "Tormenta eléctrica");
  return { lv, why };
}

async function verificacion(env, dias) {
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  const fechas = []; for (let i = dias; i >= 1; i--) { const d = new Date(hoy + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - i); fechas.push(d.toISOString().slice(0, 10)); }
  const idx = (await env.RIESGO.get("emis:indice", "json")) || [];
  const cache = {}, filas = [];
  for (const f of fechas) {
    // pronóstico vigente: la última emisión hecha antes de ese día que lo incluya
    const cand = idx.filter(e => e.fecha && e.fecha < f && e.desde <= f && e.hasta >= f);
    if (!cand.length) continue;
    const e = cand[cand.length - 1];
    if (!cache[e.id]) cache[e.id] = await env.RIESGO.get("emis:" + e.id, "json");
    const snap = cache[e.id]; if (!snap) continue;
    const obsDia = (await env.RIESGO.get("obs:" + f, "json")) || {};
    for (const s of snap.sites) {
      const c = snap.cells[s.id] && snap.cells[s.id][f]; if (!c) continue;
      const est = ESTACIONES[s.id]; const ob = est ? obsDia[est[0]] : null;
      const fila = { fecha: f, site: s.id, nombre: s.nombre, emision: e.id, plazo: Math.round((Date.parse(f) - Date.parse(e.fecha)) / 86400000),
        pr: { tmax: c.tmax, tmin: c.tmin, wlo: c.wlo, whi: c.whi, plo: c.plo, phi: c.phi, pmed: c.pmed, risk: c.risk, code: c.code } };
      if (ob && ob.t.length) {
        const no = nivelObs(ob, s, snap.thr);
        fila.ob = { tmax: ob.tmax, tmin: ob.tmin, wmax: ob.wmax, gmax: ob.gmax, lluvia: ob.lluvia, tormenta: ob.tormenta, n: ob.t.length, risk: no.lv, why: no.why };
      }
      filas.push(fila);
    }
  }
  const estaciones = Object.fromEntries(Object.entries(ESTACIONES).map(([k, v]) => [k, { icao: v[0], nombre: v[1], km: v[2] }]));
  return { desde: fechas[0], hasta: fechas[fechas.length - 1], filas, estaciones };
}


/* ================= Condición actual: METAR + red de estaciones de la DMC (Chile) ================= */
/* Estaciones de la DMC cercanas a cada sede chilena (catastro de la DMC, dic-2026): [código, nombre, km a la sede].
   La primera de cada lista es la principal; las demás, respaldo. */
const DMC_EST = {
  arica: [["180018", "Defensa Civil", 2.5], ["180016", "Universidad de Tarapacá", 0.3]],
  iquique: [["200003", "Cavancha", 0.6], ["200010", "Universidad Arturo Prat", 4.6]],
  calama: [["220026", "Chorrillos", 1.0], ["220006", "Calama DGA", 1.4]],
  antofagasta: [["230002", "Universidad Católica del Norte", 3.6], ["230905", "Oficina Meteorológica", 5.6]],
  copiapo: [["270007", "Copiapó DGA", 1.0], ["270009", "Universidad de Atacama", 1.8]],
  laserena: [["290918", "Oficina Meteorológica", 1.5], ["290907", "Campex", 2.1]],
  santiago: [["330110", "Cardenal Samoré", 1.5], ["330063", "Los Almendros, La Florida", 2.4]],
  talcahuano: [["360905", "Hualpencillo", 1.3], ["360019", "Carriel Sur", 1.1]],
  losangeles: [["370028", "Los Ángeles Sendos", 0.4], ["370050", "Los Ángeles DGA", 6.3]]
};
const OBS_TTL_MIN = 12;
const num = v => { if (v == null) return null; const x = parseFloat(String(v).replace(",", ".")); return isFinite(x) ? x : null; };
const kmh = kt => kt == null ? null : Math.round(kt * KT);

/* Control de calidad simple: límites físicos y ráfagas imposibles respecto del viento medio */
function controlCalidad(o) {
  const notas = [];
  if (o.temp != null && (o.temp < -35 || o.temp > 50)) { notas.push(`temperatura ${o.temp} °C fuera de rango`); o.temp = null; }
  if (o.viento != null && o.viento > 200) { notas.push(`viento ${o.viento} km/h fuera de rango`); o.viento = null; }
  if (o.rafaga != null && (o.rafaga > 250 || (o.rafaga >= 80 && o.rafaga > 4 * Math.max(o.viento || 0, 10)))) {
    notas.push(`ráfaga ${o.rafaga} km/h descartada (incoherente con viento medio ${o.viento ?? "–"} km/h)`); o.rafaga = null;
  }
  if (o.rafaga != null && o.viento != null && o.rafaga < o.viento) o.rafaga = o.viento;
  if (notas.length) o.qc = notas;
  return o;
}

async function leerMetarActual(env) {
  const ids = [...new Set(Object.values(ESTACIONES).map(e => e[0]))];
  const base = env.METAR_URL || "https://aviationweather.gov/api/data/metar";
  const r = await fetch(`${base}?ids=${ids.join(",")}&hours=3&format=json`, { headers: { "User-Agent": "riesgo-meteoia/1.0 (condicion actual)" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("aviationweather.gov respondió " + r.status);
  const ult = {};
  for (const o of await r.json()) if (o && o.icaoId && o.obsTime && (!ult[o.icaoId] || o.obsTime > ult[o.icaoId].obsTime)) ult[o.icaoId] = o;
  return ult;
}
async function leerDmc(env, codigo) {
  const base = env.DMC_URL || "https://climatologia.meteochile.gob.cl/application/servicios";
  const q = new URLSearchParams({ usuario: env.DMC_USUARIO, token: env.DMC_TOKEN });
  const r = await fetch(`${base}/getDatosRecientesEma/${codigo}?${q}`, { headers: { "User-Agent": "riesgo-meteoia/1.0 (condicion actual)", "Accept": "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("la DMC respondió " + r.status);
  const txt = await r.text();
  let j; try { j = JSON.parse(txt); } catch (e) { throw new Error("la DMC no entregó datos (" + (txt.slice(0, 60).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || "respuesta vacía") + ")"); }
  const de = Array.isArray(j.datosEstaciones) ? j.datosEstaciones[0] : j.datosEstaciones;
  const datos = (de && de.datos) || [];
  const ts = d => Date.parse(String(d.momento).replace(" ", "T") + "Z");
  const conDato = datos.filter(d => d && d.momento && (num(d.temperatura) != null || num(d.fuerzaDelViento) != null || num(d.fuerzaDelVientoPromedio10Minutos) != null))
    .sort((a, b) => ts(b) - ts(a));
  if (!conDato.length) return { ok: false, error: "sin datos recientes" };
  const u = conDato[0], t0 = ts(u), hora = conDato.filter(d => t0 - ts(d) <= 3600e3);
  const maxDe = k => { const v = hora.map(d => num(d[k])).filter(x => x != null); return v.length ? Math.max(...v) : null; };
  const sumaDe = k => { const v = hora.map(d => num(d[k])).filter(x => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) * 10) / 10 : null; };
  const o = {
    ok: true, t: Math.round(t0 / 1000),
    temp: num(u.temperatura),
    viento: kmh(num(u.fuerzaDelVientoPromedio10Minutos) ?? num(u.fuerzaDelVientoPromedio2Minutos) ?? num(u.fuerzaDelViento)),
    dir: num(u.direccionDelVientoPromedio10Minutos) ?? num(u.direccionDelVientoPromedio2Minutos) ?? num(u.direccionDelViento),
    rafaga: kmh(maxDe("fuerzaDelViento10MinutosMax") ?? maxDe("fuerzaDelViento02MinutosMax")),
    lluvia1h: sumaDe("aguaCaidaDelMinuto"), lluvia6h: num(u.aguaCaida6Horas), hr: num(u.humedadRelativa)
  };
  return controlCalidad(o);
}

async function condicionActual(env, forzar) {
  const k = "obs:actual", prev = await env.RIESGO.get(k, "json");
  if (!forzar && prev && Date.now() - Date.parse(prev.t) < OBS_TTL_MIN * 60e3) return prev;
  const estado = { metar: {}, dmc: {} }, sitios = {};
  let metar = {};
  try { metar = await leerMetarActual(env); } catch (e) { estado.metarError = String(e.message || e); }
  for (const [id, [icao, nombre, km]] of Object.entries(ESTACIONES)) {
    const o = metar[icao], base = { fuente: "METAR", codigo: icao, nombre: nombre.replace(" ◐", ""), km, parcial: nombre.includes("◐") };
    if (!o) { sitios[id] = { metar: Object.assign(base, { ok: false, error: "sin reporte en las últimas 3 horas" }) }; estado.metar[icao] = "sin datos"; continue; }
    const cuerpo = (o.rawOb || "").split(" RMK")[0].split(" ").slice(2).join(" ");
    const wx = ((o.wxString || "") + " " + cuerpo).split(/\s+/);
    sitios[id] = { metar: controlCalidad(Object.assign(base, { ok: true, t: o.obsTime, temp: typeof o.temp === "number" ? o.temp : null,
      viento: typeof o.wspd === "number" ? kmh(o.wspd) : null, dir: typeof o.wdir === "number" ? o.wdir : null,
      rafaga: typeof o.wgst === "number" ? kmh(o.wgst) : null,
      lluvia: wx.some(g => /^[-+]?(VC)?(SH|TS|FZ)?(RA|DZ|SN|GR|GS|PL)+$/.test(g)), tormenta: wx.some(g => /^[-+]?(VC)?TS/.test(g)),
      visib: o.visib ?? null, crudo: o.rawOb || "" })) };
    estado.metar[icao] = "ok";
  }
  if (env.DMC_USUARIO && env.DMC_TOKEN) {
    // todas las estaciones en paralelo, con tiempo límite, para no bloquear la respuesta
    const pares = Object.entries(DMC_EST).flatMap(([id, lista]) => lista.map(e => [id, e]));
    const res = await Promise.all(pares.map(async ([id, [codigo, nombre, km]]) => {
      let r; try { r = await leerDmc(env, codigo); } catch (e) { r = { ok: false, error: e && e.name === "TimeoutError" ? "la DMC no respondió a tiempo" : String(e.message || e) }; }
      estado.dmc[codigo] = r.ok ? "ok" : r.error;
      return [id, Object.assign({ fuente: "DMC", codigo, nombre, km }, r)];
    }));
    for (const [id] of Object.entries(DMC_EST)) {
      const filas = res.filter(x => x[0] === id).map(x => x[1]);
      // principal: la primera con dato de menos de 90 minutos; si no hay, la primera con dato
      const fresca = filas.find(f => f.ok && Date.now() / 1000 - f.t < 5400) || filas.find(f => f.ok) || filas[0];
      sitios[id] = Object.assign(sitios[id] || {}, { dmc: fresca, dmcTodas: filas });
    }
  } else estado.dmcError = "faltan las credenciales DMC_USUARIO y DMC_TOKEN";
  const d = { t: new Date().toISOString(), estado, sitios };
  await env.RIESGO.put(k, JSON.stringify(d), { expirationTtl: 86400 });
  return d;
}

/* ================= Línea Puertos (terminales mineros) ================= */
const PUNTOS = { ant: [[-23.76, -70.55], [-23.75, -70.75]], col: [[-23.76, -70.55], [-23.75, -70.75]], pad: [[-27.05, -70.95]], tot: [[-26.85, -70.95]], sai: [[-33.58, -71.70]] };
const UA_P = { "User-Agent": "puertos-meteoia/1.0" };
/* ---------------- datos ---------------- */
async function enCache(env, k, minutos, fn) {
  const prev = await env.RIESGO.get(k, "json");
  if (prev && Date.now() - prev.t < minutos * 60e3) return prev;
  try { const d = { t: Date.now(), d: await fn() }; await env.RIESGO.put(k, JSON.stringify(d), { expirationTtl: 7 * 86400 }); return d; }
  catch (e) { if (prev) return Object.assign(prev, { error: String(e.message || e) }); throw e; }
}
async function pedirOM(env, base, hourly, modelo, ola) {
  const pts = IDS_P.map(id => ola ? (PUNTOS[id][1] || PUNTOS[id][0]) : PUNTOS[id][0]);
  const q = new URLSearchParams({ latitude: pts.map(x => x[0]).join(","), longitude: pts.map(x => x[1]).join(","), hourly, past_days: 1, forecast_days: 11, timezone: "GMT", cell_selection: "sea" });
  if (modelo) q.set("models", modelo);
  if (base.includes("/forecast")) q.set("wind_speed_unit", "kn");
  const r = await fetch(base + "?" + q, { headers: UA_P, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error("Open-Meteo respondió " + r.status);
  const j = await r.json(); return Array.isArray(j) ? j : [j];
}
async function modeloP(env) {
  const F = env.OM_FORECAST || "https://api.open-meteo.com/v1/forecast", M = env.OM_MARINE || "https://marine-api.open-meteo.com/v1/marine";
  const [v, o, n] = await Promise.all([
    pedirOM(env, F, "wind_speed_10m,wind_direction_10m,wind_gusts_10m", "ecmwf_ifs025"),
    pedirOM(env, M, "wave_height,wave_period,wave_direction,swell_wave_height,swell_wave_period,swell_wave_direction,secondary_swell_wave_height,secondary_swell_wave_period,secondary_swell_wave_direction,wind_wave_height,wind_wave_direction", "ncep_gfswave025", true),
    pedirOM(env, M, "sea_level_height_msl").catch(() => null)]);
  const out = {};
  IDS_P.forEach((id, k) => {
    const hv = v[k].hourly, t = hv.time;
    const col = (src, c) => { if (!src || !src[k]) return t.map(() => null); const h = src[k].hourly, m = new Map(h.time.map((x, i) => [x, h[c] ? h[c][i] : null])); return t.map(x => m.get(x) ?? null); };
    out[id] = { t: t.map(x => Date.parse(x + "Z")), vel: hv.wind_speed_10m, dir: hv.wind_direction_10m, raf: hv.wind_gusts_10m,
      hs: col(o, "wave_height"), tp: col(o, "wave_period"), dp: col(o, "wave_direction"),
      h1: col(o, "swell_wave_height"), t1: col(o, "swell_wave_period"), d1: col(o, "swell_wave_direction"),
      h2: col(o, "secondary_swell_wave_height"), t2: col(o, "secondary_swell_wave_period"), d2: col(o, "secondary_swell_wave_direction"),
      hw: col(o, "wind_wave_height"), dw: col(o, "wind_wave_direction"), z: col(n, "sea_level_height_msl") };
  });
  return out;
}
async function sitport(env) {
  const B = env.SITPORT_URL || "https://orion.directemar.cl/sitport/back/users/";
  const pedir = async n => { const r = await fetch(B + n, { method: "POST", headers: UA_P, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error("SITPORT respondió " + r.status); const d = (await r.json()).recordset; if (!Array.isArray(d)) throw new Error("SITPORT: formato"); return d; };
  try { const [b, r] = await Promise.all([pedir("consultaBahias"), pedir("consultaRestricciones")]); if (!b.length) throw new Error("vacío"); return { bahias: b, restricciones: r, fuente: "SITPORT" }; }
  catch (e) {
    const r = await fetch((env.METEOIA_URL || "https://meteoia.cl") + "/data/restricciones.json", { headers: UA_P, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw e; const d = await r.json(); return { bahias: d.bahias || [], restricciones: d.restricciones || [], fuente: "copia de meteoia.cl", actualizado: d.actualizado };
  }
}
const puertosCompleto = ses => (ses.lineas || []).includes("puertos") && (ses.rol !== "cliente" || pverDe(ses).length === PVER.length);
// Archivos de meteoia.cl que usa la página puertos-10dias (mismas rutas que en el sitio)
const DATOS_P = new Set(["minera.json", "restricciones.json", "avisos.json", "nubes_mia/minera/wrf_minera.json", "nubes_mia/minera/wrf_minera_grilla.json"]);
async function datosPuertos(env, ses, archivo) {
  if (!puertosCompleto(ses)) return json({ error: "Sin acceso" }, 403);
  if (!DATOS_P.has(archivo)) return json({ error: "No encontrado" }, 404);
  try { return json(await meteoia(env, archivo)); } catch (e) { return json({ error: String(e.message || e) }, 502); }
}
async function meteoia(env, archivo) {
  const r = await fetch((env.METEOIA_URL || "https://meteoia.cl") + "/data/" + archivo, { headers: UA_P, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("meteoia.cl respondió " + r.status); return r.json();
}
function filtrarPuertos(obj, ses) {
  if (!ses.ciudades || !ses.ciudades.length || !obj) return obj;
  const ok = new Set(ses.ciudades); return Object.fromEntries(Object.entries(obj).filter(([k]) => ok.has(k)));
}


function filtrarP(obj, ses) {
  const ok = ses.puertos && ses.puertos.length ? new Set(ses.puertos) : null;
  return !ok || !obj ? obj : Object.fromEntries(Object.entries(obj).filter(([k]) => ok.has(k)));
}
async function apiPuertos(req, env, url, ses, esEditor) {
  const p = url.pathname.slice("/api/puertos".length), m = req.method;
  if (p === "/modelo" && m === "GET") {
    if (!esEditor) return json({ error: "Solo el equipo editor" }, 403);
    const d = await enCache(env, "cache:pmodelo", url.searchParams.get("forzar") === "1" ? 0 : 60, () => modeloP(env));
    return json({ t: d.t, error: d.error || null, puertos: d.d });
  }
  if (p === "/oficial" && m === "GET") {
    const [s, a] = await Promise.all([
      enCache(env, "cache:psitport", 10, () => sitport(env)).catch(e => ({ t: 0, d: null, error: String(e.message || e) })),
      enCache(env, "cache:pavisos", 10, () => meteoia(env, "avisos.json")).catch(e => ({ t: 0, d: null, error: String(e.message || e) }))]);
    return json({ sitport: s.d ? Object.assign({ t: s.t, error: s.error || null }, s.d) : { t: 0, error: s.error }, avisos: a.d ? { t: a.t, actualizado: a.d.actualizado, avisos: a.d.avisos || [] } : { t: 0, error: a.error } });
  }
  if (p === "/wrf" && m === "GET") {
    const d = await enCache(env, "cache:pwrf", 30, () => meteoia(env, "nubes_mia/minera/wrf_minera.json").catch(() => meteoia(env, "wrf_minera.json"))).catch(e => ({ t: 0, d: null, error: String(e.message || e) }));
    return json(d.d ? { t: d.t, ciclo: d.d.ciclo, generado: d.d.generado, fuente: d.d.fuente, puertos: filtrarP(d.d.puertos, ses) } : { error: d.error || "sin datos" });
  }
  if (p === "/emisiones" && m === "GET") { const idx = (await env.RIESGO.get("pemis:indice", "json")) || []; return json(idx.slice().reverse()); }
  if (p === "/emisiones/actual" && m === "GET") {
    const id = await env.RIESGO.get("pemis:actual"); if (!id) return json({ error: "Todavía no hay pronósticos portuarios emitidos" }, 404);
    const snap = await env.RIESGO.get("pemis:" + id, "json"); if (!snap) return json({ error: "Emisión no encontrada" }, 404);
    snap.puertos = filtrarP(snap.puertos, ses); snap.notas = filtrarP(snap.notas || {}, ses); return json(snap);
  }
  if (p === "/emisiones" && m === "POST") {
    if (!esEditor) return json({ error: "Solo el equipo editor puede emitir" }, 403);
    const snap = await req.json();
    if (!snap || !snap.puertos || !IDS_P.some(id => snap.puertos[id])) return json({ error: "Emisión incompleta" }, 400);
    const now = new Date(), id = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    const limpio = { id, emitido: now.toISOString(), por: ses.nombre || ses.usuario, porUsuario: ses.usuario, ciclo: String(snap.ciclo || "").slice(0, 20), datos: snap.datos || null,
      puertos: Object.fromEntries(IDS_P.filter(k => snap.puertos[k]).map(k => [k, snap.puertos[k]])),
      notas: Object.fromEntries(IDS_P.filter(k => snap.notas && snap.notas[k]).map(k => [k, String(snap.notas[k]).slice(0, 600)])), general: String(snap.general || "").slice(0, 1000) };
    const txt = JSON.stringify(limpio); if (txt.length > 5e6) return json({ error: "Emisión demasiado grande" }, 413);
    await env.RIESGO.put("pemis:" + id, txt);
    const idx = (await env.RIESGO.get("pemis:indice", "json")) || [];
    idx.push({ id, emitido: limpio.emitido, ciclo: limpio.ciclo, por: limpio.por });
    await env.RIESGO.put("pemis:indice", JSON.stringify(idx.slice(-500)));
    await env.RIESGO.put("pemis:actual", id);
    await registrar(env, { ev: "emision_puertos", usuario: ses.usuario, id });
    return json({ ok: true, id });
  }
  return json({ error: "No encontrado" }, 404);
}
