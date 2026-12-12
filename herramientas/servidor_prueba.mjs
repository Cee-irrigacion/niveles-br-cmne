// Servidor de prueba local: imita la API de Supabase con un PostgreSQL embebido (PGlite),
// para probar la app sin tocar la base real. Sólo escucha en 127.0.0.1.
//   node herramientas/servidor_prueba.mjs [archivos .sql extra...]
// Sirve previa/ en http://127.0.0.1:8766/ (la app de prueba es /app.html) y la API en /rest/v1/rpc/<función>.
// Sin archivos extra carga tres bocas de ejemplo; con los de privado/ carga las reales.
// Ayudas de prueba (sólo en este servidor):
//   GET /_prueba/claves         → las claves creadas al arrancar
//   GET /_prueba/avisos         → los avisos que habría mandado la función «avisar» (base/09_avisos.sql)
//   GET /_prueba/red?cortar=1   → simula que no hay señal (las llamadas a la API se cortan); cortar=0 la devuelve
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUERTO = Number(process.env.PUERTO || 8766);
const db = new PGlite({ extensions: { pgcrypto } });
await db.exec("create role anon nologin; create role authenticated nologin;");
for (const f of ["base/01_esquema.sql", "base/02_capas.sql", "base/03_fotos.sql", "base/04_lluvia.sql", "base/05_pronostico.sql", "base/06_modelo.sql", "base/07_contingencias.sql", "base/08_foto_novedad.sql", "base/09_avisos.sql", "base/10_cargada_tarde.sql", "base/11_alertas_aemsa.sql"]) await db.exec(fs.readFileSync(path.join(RAIZ, f), "utf8"));
const extra = process.argv.slice(2);
if (extra.length) for (const f of extra) { await db.exec(fs.readFileSync(path.resolve(f), "utf8")); console.log("cargado", f); }
else {
  await db.exec(`
    insert into bocas (br, lon, lat, progresiva_m, profundidad_m, nivel_critico_m, plan, ubicacion, monitoreada) values
      (1, -68.700, -32.900, 0, 5.00, 0.70, 'A', 'Boca de ejemplo 1', true),
      (2, -68.695, -32.901, 500, 4.50, 0.60, 'A', 'Boca de ejemplo 2', true),
      (3, -68.690, -32.902, 1000, 4.00, 0.60, 'B', 'Boca de ejemplo 3', true);
    insert into capas (nombre, datos) values
      ('calles', '[{"k":3,"n":"Calle de ejemplo","c":[[-68.705,-32.9],[-68.685,-32.903]]}]'),
      ('planes', '{"A":{"ruta":[[-68.7,-32.9],[-68.69,-32.89]],"ramo12":[],"toma":{"lon":-68.7,"lat":-32.9},"oltra":{"lon":-68.69,"lat":-32.89}},"B":{"motobomba":{"lon":-68.69,"lat":-32.902}}}');`);
  console.log("cargadas tres bocas de ejemplo");
}
const claves = {};
for (const [t, e] of [["carga", "Cuadrilla de prueba"], ["visor", "Visor de prueba"], ["admin", "Admin de prueba"]]) {
  claves[t] = (await db.query("select crear_clave($1, $2) as c", [t, e])).rows[0].c;
}
console.log("claves de prueba:", claves);

let sinRed = false;
// Avisos (base/09_avisos.sql): clave pública de prueba (no sirve para mandar nada de verdad) y lo «mandado».
const VAPID_PRUEBA = (() => { const e = crypto.createECDH("prime256v1"); e.generateKeys(); return e.getPublicKey("base64url"); })();
const avisosMandados = [];
async function despacharAvisos() {
  const r = await db.query("select avisos_tomar() as a");
  const lista = r.rows[0].a || [];
  lista.forEach((a) => avisosMandados.push({ ...a, destinos: a.destinos.length }));
  return lista.reduce((n, a) => n + a.destinos.length, 0);
}
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "apikey, content-type, accept, authorization", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const ESTADO = { "28000": 401, "42501": 403, "42883": 404, P0001: 400 };
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
  if (u.pathname === "/_prueba/claves") { res.writeHead(200, { ...CORS, "Content-Type": "application/json" }); return res.end(JSON.stringify(claves)); }
  if (u.pathname === "/_prueba/red") { sinRed = u.searchParams.get("cortar") === "1"; res.writeHead(200, CORS); return res.end(sinRed ? "sin red" : "con red"); }
  // Imitación de la función «avisar» (base/avisos/index.ts): da una clave pública de prueba y, en vez de mandar
  // notificaciones, guarda lo que habría mandado (se ve en /_prueba/avisos).
  if (u.pathname === "/functions/v1/avisar") {
    res.writeHead(200, { ...CORS, "Content-Type": "application/json" });
    if (req.method === "GET") return res.end(JSON.stringify({ publica: VAPID_PRUEBA }));
    return res.end(JSON.stringify({ enviados: await despacharAvisos() }));
  }
  if (u.pathname === "/_prueba/avisos") { res.writeHead(200, { ...CORS, "Content-Type": "application/json" }); return res.end(JSON.stringify(avisosMandados)); }
  const m = u.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
  if (m && req.method === "POST") {
    if (sinRed) return req.socket.destroy();
    let cuerpo = "";
    for await (const c of req) cuerpo += c;
    let args;
    try { args = cuerpo ? JSON.parse(cuerpo) : {}; } catch (e) { res.writeHead(400, CORS); return res.end(); }
    const nombres = Object.keys(args);
    if (!nombres.every((k) => /^p_[a-z_]+$/.test(k))) { res.writeHead(400, CORS); return res.end(); }
    const valores = nombres.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
    const sql = "select " + m[1] + "(" + nombres.map((k, i) => k + " => $" + (i + 1)).join(", ") + ") as r";
    try {
      await db.exec("set role anon");
      const r = await db.query(sql, valores);
      res.writeHead(200, { ...CORS, "Content-Type": "application/json" });
      res.end(JSON.stringify(r.rows[0].r));
      await db.exec("reset role");
      try { await despacharAvisos(); } catch (e) { console.log("avisos:", e.message); }   // acá no hay pg_net: lo que haría «avisar»
    } catch (e) {
      res.writeHead(ESTADO[e.code] || (String(e.code).startsWith("2") ? 400 : 500), { ...CORS, "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: e.code, message: e.message, details: null, hint: null }));
    } finally {
      await db.exec("reset role");
    }
    return;
  }
  // Archivos de previa/
  const archivo = path.join(RAIZ, "previa", path.normalize(decodeURIComponent(u.pathname)).replace(/^([/\\])+/, "") || "index.html");
  if (!archivo.startsWith(path.join(RAIZ, "previa")) || !fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) { res.writeHead(404); return res.end("no existe"); }
  res.writeHead(200, { "Content-Type": TIPOS[path.extname(archivo)] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(archivo).pipe(res);
}).listen(PUERTO, "127.0.0.1", () => console.log("servidor de prueba en http://127.0.0.1:" + PUERTO + "/app.html"));
