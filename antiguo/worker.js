/* Nombre antiguo del portal (riesgo-apoyomet): redirige a la dirección nueva conservando la ruta. */
const DESTINO = "https://pronosticos.meteoia.workers.dev";
export default {
  async fetch(req) {
    const u = new URL(req.url);
    return Response.redirect(DESTINO + u.pathname + u.search, 301);
  }
};
