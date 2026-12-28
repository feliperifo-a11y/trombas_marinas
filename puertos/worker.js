/* Portal del pronóstico portuario de MeteoIA (Cloudflare Worker).
   - Sirve las páginas solo a usuarios con sesión (número de usuario + clave).
   - Datos: viento ECMWF, olas GFS-Wave y nivel del mar (Open-Meteo), estado de puerto SITPORT (DIRECTEMAR),
     avisos y WRF de meteoia.cl. Se guardan en KV unos minutos para no consultar en cada visita.
   - Administrador: secretos ADMIN_USUARIO y ADMIN_CLAVE.
   Roles: "cliente" (ve la emisión vigente de sus terminales), "editor" (además emite), "admin" (además administra usuarios).
   En los usuarios, "ciudades" guarda los terminales permitidos (vacío = todos). */

const SESION_H = 12;
const MAX_FALLOS = 5, BLOQUEO_MIN = 15;
const ITER = 10000;
const PUBLICOS = new Set(["/login", "/login.html", "/riesgo.css", "/puertos.css", "/robots.txt"]);
const COOKIE = "puertos_sesion";
const IDS = ["ant", "col", "pad", "tot", "sai"];
// punto del modelo de viento/marea y punto de olas (los mismos de meteoia.cl/minera.html)
const PUNTOS = { ant: [[-23.76, -70.55], [-23.75, -70.75]], col: [[-23.76, -70.55], [-23.75, -70.75]], pad: [[-27.05, -70.95]], tot: [[-26.85, -70.95]], sai: [[-33.58, -71.70]] };
const UA = { "User-Agent": "puertos-meteoia/1.0" };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p.startsWith("/api/")) return await api(req, env, url);
      if (PUBLICOS.has(p) || p.startsWith("/assets/")) return env.ASSETS.fetch(req);
      const ses = await sesion(req, env);
      if (!ses) return Response.redirect(new URL("/login", url).toString(), 302);
      if ((p === "/editor.html" || p === "/editor") && !["editor", "admin"].includes(ses.rol))
        return Response.redirect(new URL("/", url).toString(), 302);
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

async function sesion(req, env) {
  const t = cookieDe(req); if (!t) return null;
  const s = await env.RIESGO.get("sess:" + t, "json"); if (!s) return null;
  if (s.rol !== "admin") {                        // usuario dado de baja: la sesión deja de servir
    const u = await env.RIESGO.get("user:" + s.usuario, "json");
    if (!u || !u.activo) { await env.RIESGO.delete("sess:" + t); return null; }
    s.rol = u.rol; s.ciudades = u.ciudades || []; s.nombre = u.nombre || "";
    s.mapa = u.mapa !== false; s.wa = u.wa !== false; s.informes = informesDe(u);
  }
  s.token = t; return s;
}
async function registrar(env, ev) {
  const k = "log:indice";
  const l = (await env.RIESGO.get(k, "json")) || [];
  l.push(Object.assign({ t: new Date().toISOString() }, ev));
  await env.RIESGO.put(k, JSON.stringify(l.slice(-500)));
}

/* ---------------- datos ---------------- */
async function enCache(env, k, minutos, fn) {
  const prev = await env.RIESGO.get(k, "json");
  if (prev && Date.now() - prev.t < minutos * 60e3) return prev;
  try { const d = { t: Date.now(), d: await fn() }; await env.RIESGO.put(k, JSON.stringify(d), { expirationTtl: 7 * 86400 }); return d; }
  catch (e) { if (prev) return Object.assign(prev, { error: String(e.message || e) }); throw e; }
}
async function pedirOM(env, base, hourly, modelo, ola) {
  const pts = IDS.map(id => ola ? (PUNTOS[id][1] || PUNTOS[id][0]) : PUNTOS[id][0]);
  const q = new URLSearchParams({ latitude: pts.map(x => x[0]).join(","), longitude: pts.map(x => x[1]).join(","), hourly, past_days: 1, forecast_days: 11, timezone: "GMT", cell_selection: "sea" });
  if (modelo) q.set("models", modelo);
  if (base.includes("/forecast")) q.set("wind_speed_unit", "kn");
  const r = await fetch(base + "?" + q, { headers: UA, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error("Open-Meteo respondió " + r.status);
  const j = await r.json(); return Array.isArray(j) ? j : [j];
}
async function modelo(env) {
  const F = env.OM_FORECAST || "https://api.open-meteo.com/v1/forecast", M = env.OM_MARINE || "https://marine-api.open-meteo.com/v1/marine";
  const [v, o, n] = await Promise.all([
    pedirOM(env, F, "wind_speed_10m,wind_direction_10m,wind_gusts_10m", "ecmwf_ifs025"),
    pedirOM(env, M, "wave_height,wave_period,wave_direction,swell_wave_height,swell_wave_period,swell_wave_direction,secondary_swell_wave_height,secondary_swell_wave_period,secondary_swell_wave_direction,wind_wave_height,wind_wave_direction", "ncep_gfswave025", true),
    pedirOM(env, M, "sea_level_height_msl").catch(() => null)]);
  const out = {};
  IDS.forEach((id, k) => {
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
  const pedir = async n => { const r = await fetch(B + n, { method: "POST", headers: UA, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error("SITPORT respondió " + r.status); const d = (await r.json()).recordset; if (!Array.isArray(d)) throw new Error("SITPORT: formato"); return d; };
  try { const [b, r] = await Promise.all([pedir("consultaBahias"), pedir("consultaRestricciones")]); if (!b.length) throw new Error("vacío"); return { bahias: b, restricciones: r, fuente: "SITPORT" }; }
  catch (e) {
    const r = await fetch((env.METEOIA_URL || "https://meteoia.cl") + "/data/restricciones.json", { headers: UA, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw e; const d = await r.json(); return { bahias: d.bahias || [], restricciones: d.restricciones || [], fuente: "copia de meteoia.cl", actualizado: d.actualizado };
  }
}
async function meteoia(env, archivo) {
  const r = await fetch((env.METEOIA_URL || "https://meteoia.cl") + "/data/" + archivo, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("meteoia.cl respondió " + r.status); return r.json();
}
function filtrarPuertos(obj, ses) {
  if (!ses.ciudades || !ses.ciudades.length || !obj) return obj;
  const ok = new Set(ses.ciudades); return Object.fromEntries(Object.entries(obj).filter(([k]) => ok.has(k)));
}

/* ---------------- API ---------------- */
async function api(req, env, url) {
  const p = url.pathname, m = req.method;
  if (m !== "GET" && m !== "POST" && m !== "DELETE") return json({ error: "Método no permitido" }, 405);
  if (m !== "GET") { const o = req.headers.get("Origin"); if (o && o !== url.origin) return json({ error: "Origen no permitido" }, 403); }
  if (p === "/api/login" && m === "POST") return login(req, env);
  if (p === "/api/logout" && m === "POST") {
    const t = cookieDe(req); if (t) await env.RIESGO.delete("sess:" + t);
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
  }
  const ses = await sesion(req, env);
  if (!ses) return json({ error: "Sesión no válida o vencida" }, 401);
  const esEditor = ["editor", "admin"].includes(ses.rol), esAdmin = ses.rol === "admin";

  if (p === "/api/sesion") return json({ usuario: ses.usuario, nombre: ses.nombre, rol: ses.rol, puertos: ses.ciudades || [], wa: ses.rol === "cliente" ? ses.wa !== false : true, informes: ses.rol === "cliente" ? informesDe(ses) : INFORMES.slice() });
  if (p === "/api/clave" && m === "POST") {
    if (esAdmin) return json({ error: "La clave del administrador se cambia en los secretos" }, 400);
    const b = await req.json(); const u = await env.RIESGO.get("user:" + ses.usuario, "json");
    if (!u || !igual(await hashClave(b.actual || "", u.salt, u.iter || ITER), u.hash)) return json({ error: "La clave actual no es correcta" }, 400);
    if ((b.nueva || "").length < 6) return json({ error: "La clave nueva debe tener al menos 6 caracteres" }, 400);
    u.salt = nuevaSal(); u.iter = ITER; u.hash = await hashClave(b.nueva, u.salt); u.modificado = new Date().toISOString();
    await env.RIESGO.put("user:" + ses.usuario, JSON.stringify(u)); return json({ ok: true });
  }

  /* datos en vivo: el modelo solo para el equipo editor; lo oficial para todos */
  if (p === "/api/modelo" && m === "GET") {
    if (!esEditor) return json({ error: "Solo el equipo editor" }, 403);
    const forzar = url.searchParams.get("forzar") === "1";
    const d = await enCache(env, "cache:modelo", forzar ? 0 : 60, () => modelo(env));
    return json({ t: d.t, error: d.error || null, puertos: d.d });
  }
  if (p === "/api/oficial" && m === "GET") {
    const [s, a] = await Promise.all([
      enCache(env, "cache:sitport", 10, () => sitport(env)).catch(e => ({ t: 0, d: null, error: String(e.message || e) })),
      enCache(env, "cache:avisos", 10, () => meteoia(env, "avisos.json")).catch(e => ({ t: 0, d: null, error: String(e.message || e) }))]);
    return json({ sitport: s.d ? Object.assign({ t: s.t, error: s.error || null }, s.d) : { t: 0, error: s.error }, avisos: a.d ? { t: a.t, actualizado: a.d.actualizado, avisos: a.d.avisos || [] } : { t: 0, error: a.error } });
  }
  if (p === "/api/wrf" && m === "GET") {
    const d = await enCache(env, "cache:wrf", 30, () => meteoia(env, "nubes_mia/minera/wrf_minera.json").catch(() => meteoia(env, "wrf_minera.json"))).catch(e => ({ t: 0, d: null, error: String(e.message || e) }));
    return json(d.d ? { t: d.t, ciclo: d.d.ciclo, generado: d.d.generado, fuente: d.d.fuente, puertos: filtrarPuertos(d.d.puertos, ses) } : { error: d.error || "sin datos" });
  }

  /* emisiones */
  if (p === "/api/emisiones" && m === "GET") { const idx = (await env.RIESGO.get("emis:indice", "json")) || []; return json(idx.slice().reverse()); }
  if (p === "/api/emisiones/actual" && m === "GET") {
    const id = await env.RIESGO.get("emis:actual"); if (!id) return json({ error: "Todavía no hay pronósticos emitidos" }, 404);
    const snap = await env.RIESGO.get("emis:" + id, "json"); if (!snap) return json({ error: "Emisión no encontrada" }, 404);
    snap.puertos = filtrarPuertos(snap.puertos, ses); snap.notas = filtrarPuertos(snap.notas || {}, ses); return json(snap);
  }
  if (p === "/api/emisiones" && m === "POST") {
    if (!esEditor) return json({ error: "Solo el equipo editor puede emitir" }, 403);
    const snap = await req.json();
    if (!snap || !snap.puertos || !IDS.some(id => snap.puertos[id])) return json({ error: "Emisión incompleta" }, 400);
    const now = new Date(), id = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    const limpio = { id, emitido: now.toISOString(), por: ses.nombre || ses.usuario, porUsuario: ses.usuario, ciclo: String(snap.ciclo || "").slice(0, 20), datos: snap.datos || null,
      puertos: Object.fromEntries(IDS.filter(k => snap.puertos[k]).map(k => [k, snap.puertos[k]])),
      notas: Object.fromEntries(IDS.filter(k => snap.notas && snap.notas[k]).map(k => [k, String(snap.notas[k]).slice(0, 600)])), general: String(snap.general || "").slice(0, 1000) };
    const txt = JSON.stringify(limpio); if (txt.length > 5e6) return json({ error: "Emisión demasiado grande" }, 413);
    await env.RIESGO.put("emis:" + id, txt);
    const idx = (await env.RIESGO.get("emis:indice", "json")) || [];
    idx.push({ id, emitido: limpio.emitido, ciclo: limpio.ciclo, por: limpio.por });
    await env.RIESGO.put("emis:indice", JSON.stringify(idx.slice(-500)));
    await env.RIESGO.put("emis:actual", id);
    await registrar(env, { ev: "emision", usuario: ses.usuario, id });
    return json({ ok: true, id });
  }

  /* usuarios */
  if (p === "/api/usuarios" && m === "GET") {
    if (!esAdmin) return json({ error: "Solo el administrador" }, 403);
    const out = []; let cursor;
    do {
      const l = await env.RIESGO.list({ prefix: "user:", cursor });
      for (const k of l.keys) { const u = await env.RIESGO.get(k.name, "json"); if (u) out.push({ usuario: u.usuario, nombre: u.nombre, rol: u.rol, puertos: u.ciudades || [], wa: u.wa !== false, informes: informesDe(u), activo: u.activo, creado: u.creado, ultimo: u.ultimo || null }); }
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
      { nombre: String(b.nombre || "").slice(0, 80), rol, ciudades: Array.isArray(b.puertos) ? b.puertos.filter(x => IDS.includes(x)) : [], wa: b.wa !== false, informes: informesDe(b), activo: b.activo !== false, modificado: new Date().toISOString() });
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
    const l = (await env.RIESGO.get("log:indice", "json")) || []; return json(l.slice().reverse().slice(0, 300));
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
    perfil = { usuario, nombre: "Administrador", rol: "admin", ciudades: [] };
  } else {
    const u = await env.RIESGO.get("user:" + usuario, "json");
    if (u && u.activo) {
      ok = igual(await hashClave(clave, u.salt, u.iter || ITER), u.hash);
      perfil = { usuario, nombre: u.nombre || "", rol: u.rol, ciudades: u.ciudades || [], mapa: u.mapa !== false, wa: u.wa !== false, informes: informesDe(u) };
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
