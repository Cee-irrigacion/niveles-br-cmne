// Recolector de la Dirección de Contingencias Climáticas (DCC, Gobierno de Mendoza), agrometeo.mendoza.gov.ar.
// Guarda en la base (base/07_contingencias.sql) con la clave de sensor:
//   node herramientas/contingencias.mjs estaciones   lluvia en las estaciones cercanas a la colectora
//   node herramientas/contingencias.mjs pronostico   pronóstico oficial de 5 días
// Lo corre GitHub Actions: .github/workflows/lluvia_dcc.yml (estaciones) y pronostico.yml (pronóstico).
//
// Estaciones: lee el feed público todas_instantaneas.json, el que el sitio ofrece «para consumo externo»
// (los servicios por estación son de uso exclusivo del sitio oficial: no se usan). El feed trae sólo el
// último registro de cada estación, y las estaciones registran cada 1 o 2 minutos; por eso se lee una vez
// por minuto durante VUELTAS minutos (hasta 60) y se guarda cada 10. Se guardan todos los registros con
// lluvia y el último de cada estación.
// El campo «precipitacion» no dice qué mide (lo acumulado en la hora o lo de ese registro, según el equipo):
// se guarda tal cual.
//
// Uso local: BASE=http://127.0.0.1:8766 CLAVE=... VUELTAS=1 node herramientas/contingencias.mjs estaciones
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITIO = "https://agrometeo.mendoza.gov.ar/api/";
// Números de estación de la DCC → nombre (el feed a veces trae los acentos rotos).
// Las mismas cinco que se leen de AEMSA: las más cercanas a la colectora y Perdriel (Luján).
// 10/12/2026: César sacó Los Álamos (32) e Isla Chica (58). Corralitos y Alto Agrelo no están en el feed de la DCC.
export const ESTACIONES = { 16: "Las Violetas", 14: "Russell", 12: "Perdriel" };
const AGENTE = { "User-Agent": "niveles-br-cmne (DGI Mendoza)" };

// Feed → registros de las estaciones elegidas.
export function elegir(feed) {
  if (!Array.isArray(feed)) throw new Error("El feed de la DCC no trae una lista.");
  return feed.filter((x) => ESTACIONES[x.estacion] && /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(x.fechaIngles || ""))
    .map((x) => ({ id: Number(x.estacion), nombre: ESTACIONES[x.estacion], t: x.fechaIngles.length === 16 ? x.fechaIngles + ":00" : x.fechaIngles,
      mm: x.precipitacion, lat: Number(x.lat), lon: Number(x.lng) }));
}

// Todo lo leído en las vueltas → lo que se guarda: registros distintos con lluvia y el último de cada estación.
export function resumir(registros) {
  const unicos = new Map();
  registros.forEach((r) => unicos.set(r.id + "|" + r.t, r));
  const ultimo = {};
  unicos.forEach((r) => { if (!ultimo[r.id] || r.t > ultimo[r.id].t) ultimo[r.id] = r; });
  return [...unicos.values()].filter((r) => Number(String(r.mm).replace(",", ".")) > 0 || ultimo[r.id] === r)
    .sort((a, b) => a.t.localeCompare(b.t) || a.id - b.id);
}

// Pronóstico de la DCC → lo que espera la base (sin el ícono, que viene como HTML).
export function dias(json) {
  if (!Array.isArray(json)) throw new Error("El pronóstico de la DCC no trae una lista.");
  return json.map(({ id, fecha, pronostico, maxima, minima, alerta, imagenNombre }) => ({ id, fecha, pronostico, maxima, minima, alerta, imagenNombre }));
}

async function bajar(archivo) {
  const r = await fetch(SITIO + archivo, { headers: AGENTE, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error("La DCC respondió " + r.status + " a " + archivo);
  return r.json();
}

async function guardar(funcion, cuerpo, sql) {
  const conexion = JSON.parse(fs.readFileSync(path.join(RAIZ, "conexion.json"), "utf8"));
  const base = (process.env.BASE || conexion.url).replace(/\/+$/, "");
  const publica = process.env.BASE ? "prueba-local" : conexion.clavePublica;
  const g = await fetch(base + "/rest/v1/rpc/" + funcion, {
    method: "POST", headers: { apikey: publica, "Content-Type": "application/json" },
    body: JSON.stringify({ p_clave: process.env.CLAVE, ...cuerpo }), signal: AbortSignal.timeout(30000),
  });
  const txt = await g.text();
  // Sin la parte de la base (falta correr el SQL) se avisa sin fallar, para que GitHub no mande correos.
  if (g.status === 404 || /PGRST202|42883/.test(txt)) { console.log("::warning::La base todavía no tiene esta parte: falta correr " + sql + " en Supabase."); return; }
  console.log("Base: HTTP " + g.status + " · " + txt.slice(0, 200));
  if (!g.ok) process.exitCode = 1;
}

async function principal(que) {
  if (!process.env.CLAVE) { console.log("::notice::Falta la clave de sensor. No se guarda nada."); return; }
  if (que === "pronostico") {
    const d = dias(await bajar("pronostico.php"));
    console.log("Pronóstico oficial: " + d.map((x) => x.fecha + " " + (x.imagenNombre || "") + (x.alerta ? " ALERTA " + x.alerta : "")).join(" · "));
    return guardar("app_cargar_pronostico_oficial", { p_dias: d }, "base/07_contingencias.sql");
  }
  if (que === "estaciones") {
    // GitHub larga las tareas programadas con mucho atraso (cada 50 a 60 min en vez de cada 10): por eso cada
    // corrida lee casi una hora seguida y guarda cada TANDA vueltas, para no perder lo leído si se corta.
    const vueltas = Math.max(1, Math.min(60, Number(process.env.VUELTAS) || 9)), TANDA = 10;
    let leidos = [];
    for (let i = 0; i < vueltas; i++) {
      if (i) await new Promise((r) => setTimeout(r, 60000));
      try { leidos.push(...elegir(await bajar("todas_instantaneas.json"))); }
      catch (e) { console.log("::warning::Vuelta " + (i + 1) + ": " + e.message); }
      if ((i + 1) % TANDA && i < vueltas - 1) continue;
      const l = resumir(leidos);
      leidos = [];
      if (!l.length) { console.log("::warning::Tanda hasta la vuelta " + (i + 1) + ": no se pudo leer ninguna estación."); continue; }
      console.log("Vuelta " + (i + 1) + " · registros: " + l.length + " (" + l.filter((r) => Number(String(r.mm).replace(",", ".")) > 0).length + " con lluvia) · " +
        l.map((r) => r.nombre + " " + r.t.slice(11, 16) + " " + r.mm).join(", "));
      // Si la base no responde una vez, se avisa y se sigue leyendo (la corrida igual termina en error).
      try { await guardar("app_cargar_lluvia_dcc", { p_lecturas: l }, "base/07_contingencias.sql"); }
      catch (e) { console.log("::warning::No se pudo guardar la tanda: " + e.message); process.exitCode = 1; }
    }
    return;
  }
  throw new Error("Uso: node herramientas/contingencias.mjs estaciones|pronostico");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal(process.argv[2]).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
