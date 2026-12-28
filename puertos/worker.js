/* Dirección antigua del portal portuario: la línea Puertos ahora vive en la plataforma unificada. */
const DESTINO = "https://riesgo-apoyomet.apoyomet.workers.dev";
export default {
  async fetch(req) {
    const u = new URL(req.url);
    const ruta = u.pathname === "/editor" || u.pathname === "/editor.html" ? "/puertos-editor" : u.pathname === "/login" ? "/login" : "/puertos";
    return Response.redirect(DESTINO + ruta, 301);
  }
};
